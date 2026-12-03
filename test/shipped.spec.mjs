/**
 * Shipped-build guard: this package is distributed over a git channel, where no
 * build runs on install unless the installer is permitted to run one — and pnpm
 * refuses a git dependency that declares one at all
 * (`ERR_PNPM_GIT_DEP_PREPARE_NOT_ALLOWED`, measured on pnpm 11.28.5). The
 * compiled `lib/` is therefore committed, and this guard is what keeps it from
 * drifting away from `src/`.
 *
 * Two defects separate here, and both have shipped in this family:
 *
 * - `lib/` absent from the repository — the consumer installs a package whose
 *   `main` does not exist, and the import fails with `ERR_MODULE_NOT_FOUND`;
 * - `lib/` committed but stale — the consumer runs code the sources no longer
 *   say. `pretest` compiles into the working tree first, so a forgotten rebuild
 *   appears below as a difference between the working file and the committed one.
 *
 * The third arm is the one that keeps the first two from coming back: an
 * install-time hook reintroduces the pnpm refusal even when `lib/` is present.
 *
 * @module test/shipped.spec
 */

import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const manifest = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'))

/** Paths under `pathspec` as committed at HEAD. */
function tracked(pathspec) {
  const output = execFileSync('git', ['ls-tree', '-r', '--name-only', 'HEAD', '--', pathspec], {
    cwd: ROOT,
    encoding: 'utf8',
  })
  return output.split('\n').filter(Boolean)
}

test('the guard has something to guard', () => {
  assert.equal(manifest.main, 'lib/index.js', 'the manifest entry point is the one this guard asserts on')
})

test('the build the manifest points at is committed', () => {
  const trackedLib = tracked('lib')
  assert.ok(
    trackedLib.length > 0,
    'lib/ is not in the repository: a git install runs no build it is allowed to run, so "main" would not exist',
  )
  for (const required of [manifest.main, manifest.types]) {
    assert.ok(trackedLib.includes(required), `${required} is declared by the manifest but not committed`)
  }
})

test('the committed build is the one these sources compile to', () => {
  const trackedLib = tracked('lib')
  assert.ok(trackedLib.length > 0, 'lib/ is not committed')
  const missing = []
  const stale = []
  for (const file of trackedLib) {
    const working = join(ROOT, file)
    if (!existsSync(working)) {
      missing.push(file)
      continue
    }
    const fromGit = execFileSync('git', ['show', `HEAD:${file}`], { cwd: ROOT })
    if (!readFileSync(working).equals(fromGit)) stale.push(file)
  }
  assert.deepEqual(missing, [], `committed but not built here: ${missing.join(', ')}`)
  assert.deepEqual(stale, [], `committed lib/ does not match the sources — rebuild and commit: ${stale.join(', ')}`)
})

test('no install-time script asks the installer to build it', () => {
  const scripts = manifest.scripts ?? {}
  for (const name of ['prepare', 'preinstall', 'install', 'postinstall']) {
    assert.ok(
      !(name in scripts),
      `"${name}" makes pnpm refuse a git install of this package outright (ERR_PNPM_GIT_DEP_PREPARE_NOT_ALLOWED)`,
    )
  }
  assert.ok('build' in scripts, 'the build stays runnable by hand and by prepublishOnly')
})
