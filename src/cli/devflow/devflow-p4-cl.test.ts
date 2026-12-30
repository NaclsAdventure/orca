import { describe, expect, it } from 'vitest'
import { buildP4ChangeForm, createP4Changelist, parseCreatedClNumber } from './devflow-p4-cl'

describe('devflow p4 create-cl', () => {
  it('builds a BOM-free UTF-8 Perforce change form and strips any input BOM', () => {
    const buffer = buildP4ChangeForm('\uFEFFFix shader compile\r\nLine two with 中文\r\n')
    expect(buffer[0]).not.toBe(0xef)
    expect(buffer.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf]))).toBe(false)
    expect(buffer.toString('utf8')).toBe(
      'Change:\tnew\n\nDescription:\n\tFix shader compile\n\tLine two with 中文\n'
    )
  })

  it('rejects blank descriptions', () => {
    expect(() => buildP4ChangeForm('\uFEFF   \r\n\t ')).toThrow(/non-blank/i)
  })

  it('parses created CL numbers and passes pure BOM-free stdin to p4 change -i', async () => {
    let capturedStdin: Buffer | null = null
    const res = await createP4Changelist('D:\\workspace', 'Add unit test', async ({ stdin }) => {
      capturedStdin = stdin
      return { exitCode: 0, stdout: 'Change 88421 created.\n', stderr: '' }
    })
    expect(res).toEqual({ ok: true, cl: '88421' })
    expect(capturedStdin).not.toBeNull()
    expect(capturedStdin!.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf]))).toBe(false)
    expect(parseCreatedClNumber('Change 9001 created with 0 open file(s).')).toBe('9001')
    expect(parseCreatedClNumber('Nothing created')).toBeNull()
  })

  it('surfaces errors when p4 change -i exits non-zero or returns unparseable output', async () => {
    await expect(
      createP4Changelist('D:\\workspace', 'Broken', async () => ({
        exitCode: 1,
        stdout: '',
        stderr: 'Error in change specification.'
      }))
    ).rejects.toThrow(/Error in change specification/i)

    await expect(
      createP4Changelist('D:\\workspace', 'Unexpected', async () => ({
        exitCode: 0,
        stdout: 'Unexpected output',
        stderr: ''
      }))
    ).rejects.toThrow(/Could not parse changelist number/i)
  })
})
