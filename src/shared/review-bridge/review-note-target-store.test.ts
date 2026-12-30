import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  clearReviewNoteTarget,
  readReviewNoteTarget,
  resolveReviewTargetFilePath,
  writeReviewNoteTarget
} from './review-note-target-store'

let root = ''
let fallbackDir = ''

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'orca-review-target-'))
  fallbackDir = join(root, 'fallback-store')
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

describe('review note target store', () => {
  it('stores target under .git/info for a normal Git repo without touching the working tree', async () => {
    const repo = join(root, 'repo')
    mkdirSync(join(repo, '.git'), { recursive: true })

    const targetFile = await resolveReviewTargetFilePath(repo, fallbackDir)
    expect(targetFile.replaceAll('\\', '/')).toMatch(/\/\.git\/info\/orca-review-target\.json$/)

    const written = await writeReviewNoteTarget(
      repo,
      { bot: 'Reviewer', itemNumber: 12, subject: 'Review CL 1042' },
      fallbackDir
    )
    expect(written).toMatchObject({
      bot: 'Reviewer',
      itemNumber: 12,
      subject: 'Review CL 1042'
    })
    expect(existsSync(targetFile)).toBe(true)
    expect(await readReviewNoteTarget(repo, fallbackDir)).toEqual(written)
    expect(await clearReviewNoteTarget(repo, fallbackDir)).toBe(true)
    expect(await readReviewNoteTarget(repo, fallbackDir)).toBeNull()
    expect(await clearReviewNoteTarget(repo, fallbackDir)).toBe(false)
  })

  it('stores target under the linked worktree gitdir/info when .git is a gitdir file', async () => {
    const gitdir = join(root, 'main-repo', '.git', 'worktrees', 'wt-review')
    const wt = join(root, 'wt-review')
    mkdirSync(gitdir, { recursive: true })
    mkdirSync(wt, { recursive: true })
    writeFileSync(join(wt, '.git'), `gitdir: ${gitdir}\n`, 'utf8')

    const targetFile = await resolveReviewTargetFilePath(wt, fallbackDir)
    expect(targetFile.replaceAll('\\', '/')).toMatch(
      /\/worktrees\/wt-review\/info\/orca-review-target\.json$/
    )
    await writeReviewNoteTarget(wt, { bot: 'BotA', chatId: 'chat-1' }, fallbackDir)
    expect(await readReviewNoteTarget(wt, fallbackDir)).toMatchObject({
      bot: 'BotA',
      chatId: 'chat-1'
    })
  })

  it('falls back to isolated hash storage outside non-Git workspaces', async () => {
    const folder = join(root, 'p4-checkout')
    mkdirSync(folder, { recursive: true })

    const targetFile = await resolveReviewTargetFilePath(folder, fallbackDir)
    expect(targetFile.startsWith(fallbackDir)).toBe(true)
    await writeReviewNoteTarget(folder, { bot: 'Builder' }, fallbackDir)
    expect(await readReviewNoteTarget(folder, fallbackDir)).toMatchObject({ bot: 'Builder' })
    expect(existsSync(join(folder, 'orca-review-target.json'))).toBe(false)
  })
})
