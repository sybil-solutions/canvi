package main

import (
	"bytes"
	"os"
	"os/exec"
)

// backup runs the small fleet-aware backup script embedded in the binary. The
// fleet file stays outside the repository and defines how each of the owner's
// machines is reached, so Tailscale SSH, ordinary SSH and jumphosts all work.
func (c *client) backup(args []string) {
	script := must(assets.ReadFile("skills/canvi-backup/backup.sh"))
	cmd := exec.Command("bash", append([]string{"-s", "--"}, args...)...)
	cmd.Stdin = bytes.NewReader(script)
	cmd.Stdout, cmd.Stderr, cmd.Env = os.Stdout, os.Stderr, os.Environ()
	must(0, cmd.Run())
}
