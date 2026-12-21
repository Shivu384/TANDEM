package realtime

import (
	"errors"
	"fmt"
)

// y-websocket outer message types.
const (
	MsgSync      uint64 = 0
	MsgAwareness uint64 = 1
)

// y-protocols/sync subtypes.
const (
	SyncStep1  uint64 = 0
	SyncStep2  uint64 = 1
	SyncUpdate uint64 = 2
)

// EmptyYjsUpdate is the 2-byte V1 encoding of an empty Yjs document update (0 structs, 0 delete entries).
var EmptyYjsUpdate = []byte{0x00, 0x00}

// EmptyStateVector is the 1-byte V1 encoding of an empty Yjs state vector (0 clients).
var EmptyStateVector = []byte{0x00}

var (
	ErrTruncated    = errors.New("unexpected end of buffer")
	ErrVarUintLimit = errors.New("varuint overflow")
	ErrInvalidFrame = errors.New("invalid y-websocket frame")
)

// AppendVarUint encodes v as an unsigned LEB128 varuint (lib0 format) and appends it to dst.
func AppendVarUint(dst []byte, v uint64) []byte {
	for v > 0x7f {
		dst = append(dst, byte(0x80|(v&0x7f)))
		v >>= 7
	}
	return append(dst, byte(v))
}

// ReadVarUint decodes an unsigned LEB128 varuint (lib0 format) from src.
// Returns the decoded value, bytes consumed, and any error.
func ReadVarUint(src []byte) (uint64, int, error) {
	var num uint64
	var shift uint
	for i, b := range src {
		if i >= 10 {
			return 0, 0, ErrVarUintLimit
		}
		if i == 9 && b > 1 {
			return 0, 0, ErrVarUintLimit
		}
		num |= uint64(b&0x7f) << shift
		if b < 0x80 {
			return num, i + 1, nil
		}
		shift += 7
	}
	return 0, 0, ErrTruncated
}

// AppendVarBytes writes a length-prefixed byte slice (lib0 writeVarUint8Array).
func AppendVarBytes(dst, data []byte) []byte {
	dst = AppendVarUint(dst, uint64(len(data)))
	return append(dst, data...)
}

// ReadVarBytes reads a length-prefixed byte slice (lib0 readVarUint8Array).
// The returned slice aliases src.
func ReadVarBytes(src []byte) ([]byte, int, error) {
	n, consumed, err := ReadVarUint(src)
	if err != nil {
		return nil, 0, err
	}
	if n > uint64(len(src)-consumed) {
		return nil, 0, ErrTruncated
	}
	end := consumed + int(n)
	return src[consumed:end], end, nil
}

// AppendVarString writes a length-prefixed UTF-8 string (lib0 writeVarString).
func AppendVarString(dst []byte, s string) []byte {
	dst = AppendVarUint(dst, uint64(len(s)))
	return append(dst, s...)
}

// ReadVarString reads a length-prefixed UTF-8 string (lib0 readVarString).
func ReadVarString(src []byte) (string, int, error) {
	b, consumed, err := ReadVarBytes(src)
	if err != nil {
		return "", 0, err
	}
	return string(b), consumed, nil
}

// ParsedMessage represents the outer y-websocket envelope without decoding Yjs document contents.
type ParsedMessage struct {
	Type        uint64
	SyncSubtype uint64
	Payload     []byte
}

// ParseMessage decodes the outer y-websocket message framing.
// It never decodes Yjs CRDT document contents.
func ParseMessage(frame []byte) (ParsedMessage, error) {
	msgType, n, err := ReadVarUint(frame)
	if err != nil {
		return ParsedMessage{}, fmt.Errorf("%w: message type: %w", ErrInvalidFrame, err)
	}
	rest := frame[n:]

	switch msgType {
	case MsgSync:
		subtype, sn, err := ReadVarUint(rest)
		if err != nil {
			return ParsedMessage{}, fmt.Errorf("%w: sync subtype: %w", ErrInvalidFrame, err)
		}
		if subtype != SyncStep1 && subtype != SyncStep2 && subtype != SyncUpdate {
			return ParsedMessage{}, fmt.Errorf("%w: unknown sync subtype %d", ErrInvalidFrame, subtype)
		}
		payload, pn, err := ReadVarBytes(rest[sn:])
		if err != nil {
			return ParsedMessage{}, fmt.Errorf("%w: sync payload: %w", ErrInvalidFrame, err)
		}
		if pn != len(rest[sn:]) {
			return ParsedMessage{}, fmt.Errorf("%w: trailing sync bytes", ErrInvalidFrame)
		}
		return ParsedMessage{
			Type:        MsgSync,
			SyncSubtype: subtype,
			Payload:     payload,
		}, nil

	case MsgAwareness:
		payload, pn, err := ReadVarBytes(rest)
		if err != nil {
			return ParsedMessage{}, fmt.Errorf("%w: awareness payload: %w", ErrInvalidFrame, err)
		}
		if pn != len(rest) {
			return ParsedMessage{}, fmt.Errorf("%w: trailing awareness bytes", ErrInvalidFrame)
		}
		return ParsedMessage{
			Type:    MsgAwareness,
			Payload: payload,
		}, nil

	default:
		return ParsedMessage{
			Type:    msgType,
			Payload: rest,
		}, nil
	}
}

// EncodeSyncStep1 wraps a state vector into a y-websocket sync step1 frame.
func EncodeSyncStep1(stateVector []byte) []byte {
	if len(stateVector) == 0 {
		stateVector = EmptyStateVector
	}
	buf := make([]byte, 0, 2+1+len(stateVector))
	buf = AppendVarUint(buf, MsgSync)
	buf = AppendVarUint(buf, SyncStep1)
	return AppendVarBytes(buf, stateVector)
}

// EncodeSyncStep2 wraps a Yjs update into a y-websocket sync step2 frame.
func EncodeSyncStep2(update []byte) []byte {
	if len(update) == 0 {
		update = EmptyYjsUpdate
	}
	buf := make([]byte, 0, 2+1+len(update))
	buf = AppendVarUint(buf, MsgSync)
	buf = AppendVarUint(buf, SyncStep2)
	return AppendVarBytes(buf, update)
}

// EncodeSyncUpdate wraps a Yjs update into a y-websocket sync update frame.
func EncodeSyncUpdate(update []byte) []byte {
	buf := make([]byte, 0, 2+5+len(update))
	buf = AppendVarUint(buf, MsgSync)
	buf = AppendVarUint(buf, SyncUpdate)
	return AppendVarBytes(buf, update)
}

// EncodeAwareness wraps an awareness payload into a y-websocket awareness frame.
func EncodeAwareness(payload []byte) []byte {
	buf := make([]byte, 0, 1+5+len(payload))
	buf = AppendVarUint(buf, MsgAwareness)
	return AppendVarBytes(buf, payload)
}

// IsEmptyYjsUpdate returns true if payload is empty or equals the 2-byte empty Yjs V1 update sentinel [0, 0].
// It does not decode document content.
func IsEmptyYjsUpdate(payload []byte) bool {
	return len(payload) == 0 || (len(payload) == 2 && payload[0] == 0x00 && payload[1] == 0x00)
}

// AwarenessEntry captures just enough metadata from an awareness update to track client IDs and clocks.
type AwarenessEntry struct {
	ClientID uint64
	Clock    uint64
	Removed  bool
}

// ParseAwarenessUpdates extracts client IDs, clocks, and removal flags from a y-protocols awareness payload.
func ParseAwarenessUpdates(payload []byte) ([]AwarenessEntry, error) {
	count, pos, err := ReadVarUint(payload)
	if err != nil {
		return nil, fmt.Errorf("%w: awareness count: %w", ErrInvalidFrame, err)
	}
	// Sanity cap to prevent malicious huge pre-allocations on malformed frames.
	if count > uint64(len(payload)-pos) {
		return nil, fmt.Errorf("%w: awareness count exceeds payload", ErrInvalidFrame)
	}

	entries := make([]AwarenessEntry, 0, count)
	for i := uint64(0); i < count; i++ {
		clientID, n, err := ReadVarUint(payload[pos:])
		if err != nil {
			return nil, fmt.Errorf("%w: awareness clientID: %w", ErrInvalidFrame, err)
		}
		pos += n

		clock, n, err := ReadVarUint(payload[pos:])
		if err != nil {
			return nil, fmt.Errorf("%w: awareness clock: %w", ErrInvalidFrame, err)
		}
		pos += n

		state, n, err := ReadVarString(payload[pos:])
		if err != nil {
			return nil, fmt.Errorf("%w: awareness state: %w", ErrInvalidFrame, err)
		}
		pos += n

		entries = append(entries, AwarenessEntry{
			ClientID: clientID,
			Clock:    clock,
			Removed:  state == "null",
		})
	}
	return entries, nil
}

// EncodeAwarenessRemoval builds a y-websocket awareness frame setting each clientID's state to "null"
// with clock incremented by 1 so peers accept the removal.
func EncodeAwarenessRemoval(entries []AwarenessEntry) []byte {
	payload := make([]byte, 0, 1+len(entries)*16)
	payload = AppendVarUint(payload, uint64(len(entries)))
	for _, e := range entries {
		payload = AppendVarUint(payload, e.ClientID)
		payload = AppendVarUint(payload, e.Clock+1)
		payload = AppendVarString(payload, "null")
	}
	return EncodeAwareness(payload)
}
