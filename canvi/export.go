package main

// Static export and GitHub Pages deployment from the command line. Publishing
// touches only the chosen Pages branch; it never force-pushes or changes the
// repository's default branch.

import (
	"archive/zip"
	"bytes"
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
)

var repoRe = regexp.MustCompile(`^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$`)

func (c *client) site(id string, args []string, fl map[string][]string) {
	if len(args) == 0 {
		die("site: use export or github\n  canvi site export ID --dir DIR\n  canvi site github ID --repo OWNER/REPO [--branch gh-pages] [--cname example.com]")
	}
	switch args[0] {
	case "export":
		dir := first(fl, "dir")
		if dir == "" {
			die("site export needs --dir DIR")
		}
		ents, _ := os.ReadDir(dir)
		if len(ents) != 0 {
			die("site export needs an empty folder, not %s", dir)
		}
		must(0, c.exportZip(id, dir, fl))
		fmt.Printf("Static site exported to %s\n", dir)
	case "github":
		must(0, c.githubPages(id, first(fl, "repo"), first(fl, "branch"), first(fl, "cname"), fl))
	default:
		die("site: unknown operation %q", args[0])
	}
}

func (c *client) exportZip(id, dir string, fl map[string][]string) error {
	v, q := first(fl, "v"), ""
	if v != "" {
		n, err := strconv.Atoi(v)
		if err != nil || n < 1 {
			return fmt.Errorf("bad version %q", v)
		}
		q = "?v=" + v
	}
	var raw []byte
	if err := c.do("GET", "/api/a/"+id+"/site.zip"+q, nil, &raw); err != nil {
		return err
	}
	z, err := zip.NewReader(bytes.NewReader(raw), int64(len(raw)))
	if err != nil {
		return err
	}
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return err
	}
	root, err := os.OpenRoot(dir)
	if err != nil {
		return err
	}
	defer root.Close()
	for _, f := range z.File {
		name, ok := safePath(f.Name)
		if !ok {
			return fmt.Errorf("unsafe file in export: %s", f.Name)
		}
		if f.FileInfo().IsDir() {
			continue
		}
		r, err := f.Open()
		if err != nil {
			return err
		}
		var b bytes.Buffer
		_, err = b.ReadFrom(r)
		r.Close()
		if err != nil {
			return err
		}
		if err := root.MkdirAll(filepath.Dir(name), 0o755); err != nil {
			return err
		}
		if err := root.WriteFile(name, b.Bytes(), 0o644); err != nil {
			return err
		}
	}
	return nil
}

func command(dir, name string, args ...string) (string, error) {
	cmd := exec.Command(name, args...)
	cmd.Dir = dir
	out, err := cmd.CombinedOutput()
	return strings.TrimSpace(string(out)), err
}

func git(dir string, args ...string) (string, error) {
	// Ask gh for credentials per invocation, without changing global git config.
	args = append([]string{"-C", dir, "-c", "credential.helper=", "-c", "credential.helper=!gh auth git-credential"}, args...)
	return command("", "git", args...)
}

func (c *client) githubPages(id, repo, branch, cname string, fl map[string][]string) error {
	if !repoRe.MatchString(repo) {
		return fmt.Errorf("--repo must be OWNER/REPO")
	}
	if branch == "" {
		branch = "gh-pages"
	}
	if !nameRe.MatchString(branch) {
		return fmt.Errorf("the branch must be one plain name")
	}
	if cname != "" && !regexp.MustCompile(`^(?=.{1,253}$)[A-Za-z0-9.-]+\.[A-Za-z]{2,}$`).MatchString(cname) {
		return fmt.Errorf("bad custom domain %q", cname)
	}
	if _, err := exec.LookPath("gh"); err != nil {
		return fmt.Errorf("GitHub Pages needs the gh command: https://cli.github.com")
	}
	if out, err := command("", "gh", "repo", "view", repo, "--json", "nameWithOwner", "--jq", ".nameWithOwner"); err != nil {
		return fmt.Errorf("cannot use %s: %s", repo, out)
	}
	work, err := os.MkdirTemp("", "canvi-pages-")
	if err != nil {
		return err
	}
	defer os.RemoveAll(work)
	if out, err := git(work, "init", "-q"); err != nil {
		return fmt.Errorf("git init: %s", out)
	}
	if out, err := git(work, "remote", "add", "origin", "https://github.com/"+repo+".git"); err != nil {
		return fmt.Errorf("git remote: %s", out)
	}
	_, fetchErr := git(work, "fetch", "--depth=1", "origin", branch)
	if fetchErr == nil {
		if out, err := git(work, "checkout", "-q", "-B", branch, "FETCH_HEAD"); err != nil {
			return fmt.Errorf("git checkout: %s", out)
		}
	} else if out, err := git(work, "checkout", "-q", "--orphan", branch); err != nil {
		return fmt.Errorf("git branch: %s", out)
	}
	// Replace the exported site on this branch only, never the .git directory.
	entries, err := os.ReadDir(work)
	if err != nil {
		return err
	}
	for _, entry := range entries {
		if entry.Name() != ".git" {
			if err := os.RemoveAll(filepath.Join(work, entry.Name())); err != nil {
				return err
			}
		}
	}
	if err := c.exportZip(id, work, fl); err != nil {
		return err
	}
	if cname != "" {
		if err := os.WriteFile(filepath.Join(work, "CNAME"), []byte(cname+"\n"), 0o644); err != nil {
			return err
		}
	}
	login, err := command("", "gh", "api", "user", "--jq", ".login")
	if err != nil || login == "" {
		login = "canvi"
	}
	identity, _ := command("", "gh", "api", "user", "--jq", `"\(.id)+\(.login)@users.noreply.github.com"`)
	if identity == "" {
		identity = "canvi@localhost"
	}
	_, _ = git(work, "config", "user.name", login)
	_, _ = git(work, "config", "user.email", identity)
	if out, err := git(work, "add", "-A"); err != nil {
		return fmt.Errorf("git add: %s", out)
	}
	meta := view{}
	_ = c.do("GET", "/api/a/"+id, nil, &meta)
	message := fmt.Sprintf("Publish %s · Canvi v%d", meta.Title, meta.Head)
	if _, diffErr := git(work, "diff", "--cached", "--quiet"); diffErr == nil {
		fmt.Printf("No changes to publish on %s/%s.\n", repo, branch)
	} else if out, err := git(work, "commit", "-q", "-m", message); err != nil {
		return fmt.Errorf("git commit: %s", out)
	} else if out, err := git(work, "push", "origin", branch); err != nil {
		return fmt.Errorf("git push refused (nothing was forced): %s", out)
	}
	// Enable Pages if necessary, and put its address on the repository.
	_, postErr := command("", "gh", "api", "repos/"+repo+"/pages", "-X", "POST", "-f", "source.branch="+branch, "-f", "source.path=/")
	if postErr != nil {
		if out, err := command("", "gh", "api", "repos/"+repo+"/pages", "-X", "PATCH", "-f", "source.branch="+branch, "-f", "source.path=/"); err != nil {
			return fmt.Errorf("could not enable GitHub Pages: %s", out)
		}
	}
	var site struct {
		URL string `json:"html_url"`
	}
	if out, err := command("", "gh", "api", "repos/"+repo+"/pages"); err == nil {
		_ = json.Unmarshal([]byte(out), &site)
	}
	if site.URL == "" {
		site.URL = "https://github.com/" + repo + "/actions?query=pages+deployment"
	}
	_, _ = command("", "gh", "repo", "edit", repo, "--homepage", site.URL)
	fmt.Printf("Published to GitHub Pages: %s\nRepository: https://github.com/%s\nBranch: %s\n", site.URL, repo, branch)
	return nil
}
