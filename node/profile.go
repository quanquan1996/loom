package main

import (
	"fmt"
	"os"
	"path/filepath"
	"regexp"
)

// A profile is a second (third, …) loom-node on the same OS account, joined to
// a different loom — e.g. two people sharing one home PC, each with their own
// loom. `--profile NAME` (or LOOM_NODE_PROFILE) gives every name this node owns
// a "-NAME" suffix: its binary (loom-node-NAME, so a reinstall from one loom
// never replaces the other's file — on macOS that would drop its privacy
// grants), config dir, state dir, launchd label, systemd unit, Termux boot
// script, Windows Run value and daemon exe. Sibling dirs, not subdirs, so
// removing one profile can never take another's files with it.
//
// No profile is the default node, with exactly the names it always had.
var profile string

var profileName = regexp.MustCompile(`^[a-z0-9][a-z0-9-]{0,31}$`)

// takeProfile removes `--profile NAME` / `--profile=NAME` from args, wherever it
// is, and sets profile from it, else from LOOM_NODE_PROFILE.
func takeProfile(args []string) ([]string, error) {
	p := os.Getenv("LOOM_NODE_PROFILE")
	out := make([]string, 0, len(args))
	for i := 0; i < len(args); i++ {
		a := args[i]
		switch {
		case a == "--profile" || a == "-profile":
			if i+1 >= len(args) {
				return nil, fmt.Errorf("--profile needs a name")
			}
			p = args[i+1]
			i++
		case len(a) > 10 && a[:10] == "--profile=":
			p = a[10:]
		default:
			out = append(out, a)
		}
	}
	if p != "" && !profileName.MatchString(p) {
		return nil, fmt.Errorf("profile %q: use lowercase letters, digits and -, at most 32", p)
	}
	profile = p
	return out, nil
}

// suffix is "" for the default node, "-NAME" for a profile.
func suffix() string {
	if profile == "" {
		return ""
	}
	return "-" + profile
}

func home() string {
	h, err := os.UserHomeDir()
	if err != nil {
		return "."
	}
	return h
}

func configDir() string { return filepath.Join(home(), ".config", "loom-node"+suffix()) }

// daemonArgs is how the service starts this node.
func daemonArgs() []string {
	if profile == "" {
		return []string{"daemon"}
	}
	return []string{"daemon", "--profile", profile}
}

func launchdLabel() string {
	if profile == "" {
		return "cloud.loom.node"
	}
	return "cloud.loom.node." + profile
}

func systemdUnit() string { return "loom-node" + suffix() + ".service" }

// The daemon exe's name on Windows; distinct per profile so taskkill /IM only
// stops this one.
func daemonExe() string { return "loom-noded" + suffix() + ".exe" }
func cliExe() string    { return "loom-node" + suffix() + ".exe" }
func runValue() string  { return "loom-node" + suffix() }

// ownBinary: exe is named for this profile (loom-node[-NAME], or on Windows
// loom-node[-NAME].exe / loom-noded[-NAME].exe). Tests run as other names.
func ownBinary(exe string) bool {
	switch filepath.Base(exe) {
	case "loom-node" + suffix(), cliExe(), daemonExe():
		return true
	}
	return profile == "" // the default node keeps its old behaviour
}
