package rbac

import (
	"context"
	"crypto/sha256"
	"errors"
	"time"

	"github.com/Shivu384/TANDEM/services/api/internal/db"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

// Role represents a workspace or share-link role.
type Role string

const (
	RoleOwner     Role = "owner"
	RoleEditor    Role = "editor"
	RoleCommenter Role = "commenter"
	RoleViewer    Role = "viewer"
)

// Rank returns the ordinal privilege level for a role.
func (r Role) Rank() int {
	switch r {
	case RoleOwner:
		return 4
	case RoleEditor:
		return 3
	case RoleCommenter:
		return 2
	case RoleViewer:
		return 1
	default:
		return 0
	}
}

// Valid reports whether r is a recognized role.
func (r Role) Valid() bool {
	return r.Rank() > 0
}

// ValidInviteRole reports whether r can be assigned via an invite or share link.
func ValidInviteRole(r Role) bool {
	return r == RoleEditor || r == RoleCommenter || r == RoleViewer
}

// Action enumerates all authorization actions checked by Authorize.
type Action string

const (
	ActionWorkspaceRead          Action = "workspace:read"
	ActionWorkspaceUpdate        Action = "workspace:update"
	ActionWorkspaceDelete        Action = "workspace:delete"
	ActionWorkspaceManageMembers Action = "workspace:manage_members"
	ActionWorkspaceManageInvites Action = "workspace:manage_invites"

	ActionDocRead         Action = "doc:read"
	ActionDocCreate       Action = "doc:create"
	ActionDocUpdate       Action = "doc:update"
	ActionDocTrash        Action = "doc:trash"
	ActionDocRestore      Action = "doc:restore"
	ActionDocDelete       Action = "doc:delete"
	ActionDocComment      Action = "doc:comment"
	ActionDocFavorite     Action = "doc:favorite"
	ActionDocManageShares Action = "doc:manage_shares"
)

// ErrNotFound indicates the target workspace or document does not exist.
var ErrNotFound = errors.New("resource not found")

// Principal identifies the caller making a request.
type Principal struct {
	UserID     uuid.UUID
	ShareToken string
}

// Decision captures the result of an authorization check.
type Decision struct {
	Allowed     bool
	Role        Role
	ViaShare    bool
	ShareLinkID uuid.UUID
	WorkspaceID uuid.UUID
}

// Store is the minimal read interface required by Authorize.
type Store interface {
	GetWorkspaceByID(ctx context.Context, id uuid.UUID) (db.Workspace, error)
	GetWorkspaceMember(ctx context.Context, arg db.GetWorkspaceMemberParams) (db.WorkspaceMember, error)
	GetDocumentByID(ctx context.Context, id uuid.UUID) (db.GetDocumentByIDRow, error)
	GetShareLinkByTokenHash(ctx context.Context, tokenHash []byte) (db.ShareLink, error)
}

// RoleAllowsAction encodes the RBAC permission matrix.
func RoleAllowsAction(role Role, action Action, viaShare bool) bool {
	if !role.Valid() {
		return false
	}
	if viaShare {
		switch action {
		case ActionDocRead:
			return role.Rank() >= RoleViewer.Rank()
		case ActionDocComment:
			return role.Rank() >= RoleCommenter.Rank()
		case ActionDocUpdate:
			return role.Rank() >= RoleEditor.Rank()
		default:
			return false
		}
	}

	switch action {
	case ActionWorkspaceRead, ActionDocRead, ActionDocFavorite:
		return role.Rank() >= RoleViewer.Rank()
	case ActionDocComment:
		return role.Rank() >= RoleCommenter.Rank()
	case ActionDocCreate, ActionDocUpdate, ActionDocTrash, ActionDocRestore, ActionDocDelete, ActionDocManageShares:
		return role.Rank() >= RoleEditor.Rank()
	case ActionWorkspaceUpdate, ActionWorkspaceDelete, ActionWorkspaceManageMembers, ActionWorkspaceManageInvites:
		return role == RoleOwner
	default:
		return false
	}
}

// Authorize is the single central authorization function for workspaces, documents, and share links.
func Authorize(ctx context.Context, store Store, p Principal, workspaceID, docID uuid.UUID, action Action) (Decision, error) {
	now := time.Now().UTC()

	var doc *db.GetDocumentByIDRow
	if docID != uuid.Nil {
		row, err := store.GetDocumentByID(ctx, docID)
		if err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				return Decision{}, ErrNotFound
			}
			return Decision{}, err
		}
		if workspaceID != uuid.Nil && row.WorkspaceID != workspaceID {
			return Decision{}, ErrNotFound
		}
		doc = &row
		workspaceID = row.WorkspaceID
	} else if workspaceID != uuid.Nil {
		if _, err := store.GetWorkspaceByID(ctx, workspaceID); err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				return Decision{}, ErrNotFound
			}
			return Decision{}, err
		}
	} else {
		return Decision{}, ErrNotFound
	}

	decision := Decision{WorkspaceID: workspaceID}

	// Evaluate workspace membership if user is authenticated.
	var memberDecision Decision
	if p.UserID != uuid.Nil {
		m, err := store.GetWorkspaceMember(ctx, db.GetWorkspaceMemberParams{
			WorkspaceID: workspaceID,
			UserID:      p.UserID,
		})
		if err == nil {
			role := Role(m.Role)
			memberDecision = Decision{
				Allowed:     RoleAllowsAction(role, action, false),
				Role:        role,
				ViaShare:    false,
				WorkspaceID: workspaceID,
			}
		} else if !errors.Is(err, pgx.ErrNoRows) {
			return Decision{}, err
		}
	}

	// Evaluate share link if targeting a specific non-trashed document.
	var shareDecision Decision
	if doc != nil && doc.TrashedAt == nil && p.ShareToken != "" {
		sum := sha256.Sum256([]byte(p.ShareToken))
		link, err := store.GetShareLinkByTokenHash(ctx, sum[:])
		if err == nil {
			active := link.DocID == doc.ID &&
				link.RevokedAt == nil &&
				(link.ExpiresAt == nil || link.ExpiresAt.After(now))
			if active {
				role := Role(link.Role)
				shareDecision = Decision{
					Allowed:     RoleAllowsAction(role, action, true),
					Role:        role,
					ViaShare:    true,
					ShareLinkID: link.ID,
					WorkspaceID: workspaceID,
				}
			}
		} else if !errors.Is(err, pgx.ErrNoRows) {
			return Decision{}, err
		}
	}

	// Choose the authorizing decision with the highest role privilege.
	switch {
	case memberDecision.Allowed && shareDecision.Allowed:
		if shareDecision.Role.Rank() > memberDecision.Role.Rank() {
			return shareDecision, nil
		}
		return memberDecision, nil
	case memberDecision.Allowed:
		return memberDecision, nil
	case shareDecision.Allowed:
		return shareDecision, nil
	case memberDecision.Role.Valid():
		return memberDecision, nil
	case shareDecision.Role.Valid():
		return shareDecision, nil
	default:
		return decision, nil
	}
}
