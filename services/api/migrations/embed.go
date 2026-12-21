package migrations

import "embed"

// FS embeds SQL migration files for golang-migrate iofs execution.
//
//go:embed *.sql
var FS embed.FS
