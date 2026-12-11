'use strict';

const { execFile } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

// Runs git directly, without a shell, so arguments are never read by cmd.exe.
function git(cwd, args) {
  return new Promise((resolve, reject) => {
    execFile('git', args, { cwd, windowsHide: true, timeout: 15000 }, (err, stdout, stderr) => {
      if (err) {
        if (err.code === 'ENOENT') reject(new Error('Git is not installed or not on PATH'));
        else reject(new Error(String(stderr || err.message).trim()));
        return;
      }
      resolve(String(stdout).trim());
    });
  });
}

const NAME = /^[A-Za-z0-9_-]{1,40}$/;

// Gives one agent its own branch and folder, next to the repository, so agents never write over each other.
async function createWorktree(repo, name) {
  if (typeof repo !== 'string' || typeof name !== 'string') throw new Error('Invalid request');
  if (!NAME.test(name)) throw new Error('Agent name: letters, digits, - and _ only');

  const root = path.resolve(repo.trim());
  if (!fs.existsSync(root)) throw new Error('Repository folder not found');

  const top = path.resolve(await git(root, ['rev-parse', '--show-toplevel']));
  const dir = path.join(path.dirname(top), `${path.basename(top)}-worktrees`, name);
  if (fs.existsSync(dir)) throw new Error('A worktree with this name already exists');

  fs.mkdirSync(path.dirname(dir), { recursive: true });
  await git(top, ['worktree', 'add', '-b', `nexus/${name}`, dir]);
  return dir;
}

// Changes in a worktree against its last commit, including new files git does not track yet.
async function changes(cwd) {
  const stat = await git(cwd, ['diff', '--shortstat', 'HEAD']);
  const untracked = (await git(cwd, ['ls-files', '--others', '--exclude-standard']))
    .split(/\r?\n/)
    .filter(Boolean).length;
  const parts = [stat.replace(/\s+/g, ' ').trim() || 'no changes'];
  if (untracked) parts.push(`${untracked} new`);
  return parts.join(' · ');
}

// The full patch of a worktree against its last commit, for the changes dialog.
async function diff(cwd) {
  return git(cwd, ['diff', 'HEAD']);
}

module.exports = { createWorktree, changes, diff };
