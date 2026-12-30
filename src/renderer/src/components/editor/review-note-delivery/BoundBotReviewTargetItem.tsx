import React, { useEffect, useState } from 'react'
import { Bot } from 'lucide-react'
import { toast } from 'sonner'
import {
  formatReviewTargetPrimaryLabel,
  type ReviewNoteTarget
} from '#shared/review-bridge/review-note-target-contract'
import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import { selectKnownWorktreeById } from '@/store/workspaces/selection/known-worktree-selection'
import {
  deliverNotesToBoundBotTarget,
  reviewTargetSecondaryText
} from './bound-bot-review-target-send'

const WORKTREE_PATH_FIELDS = [
  'activeWorktreeId',
  'activeWorkspaceExecutionHostId',
  'detectedWorktreesByRepo',
  'floatingWorkspacePath',
  'folderWorkspaces',
  'projectGroups',
  'repos',
  'worktreesByRepo'
] as const

export function BoundBotReviewTargetItem({
  worktreeId,
  prompt,
  disabled,
  canSendPrompt,
  onPromptDelivered,
  onPromptHandedOff
}: {
  worktreeId: string
  prompt: string
  disabled: boolean
  canSendPrompt?: () => boolean
  onPromptDelivered?: () => void
  onPromptHandedOff?: (delivered: Promise<unknown>) => void
}): React.JSX.Element | null {
  const t = useTranslate()
  const worktreePath = useAppStoreFields(
    WORKTREE_PATH_FIELDS,
    (state) => selectKnownWorktreeById(state, worktreeId)?.path ?? null
  )
  const [target, setTarget] = useState<ReviewNoteTarget | null>(null)

  useEffect(() => {
    const api = window.api.reviewBridge
    if (!worktreePath || !api) {
      setTarget(null)
      return
    }
    let cancelled = false
    void api
      .getTarget(worktreePath)
      .then((found) => {
        if (!cancelled) {
          setTarget(found)
        }
      })
      .catch(() => {
        if (!cancelled) {
          setTarget(null)
        }
      })
    return () => {
      cancelled = true
    }
  }, [worktreePath])

  if (!target || !worktreePath) {
    return null
  }

  const primary = formatReviewTargetPrimaryLabel(target)
  const secondary = reviewTargetSecondaryText(
    target,
    t('components.editor.reviewNotesSendMenu.boundBotSession', 'Bound bot session')
  )

  const handleSend = (): void => {
    if (disabled) {
      return
    }
    if (canSendPrompt && !canSendPrompt()) {
      return
    }
    const pending = toast.loading(
      t('auto.components.editor.ReviewNotesSendMenuContent.50f7e753ea', 'Sending notes...')
    )
    const sending = deliverNotesToBoundBotTarget({
      worktreePath,
      prompt,
      expectedTarget: {
        bot: target.bot,
        chatId: target.chatId,
        itemNumber: target.itemNumber,
        updatedAt: target.updatedAt
      },
      api: window.api.reviewBridge
    }).then((outcome) => {
      if (outcome.ok) {
        onPromptDelivered?.()
        toast.success(
          t('components.editor.reviewNotesSendMenu.sentToBoundBot', 'Sent to {{bot}}.', {
            bot: outcome.botName
          }),
          { id: pending }
        )
        return
      }
      toast.error(outcome.message, { id: pending })
    })
    onPromptHandedOff?.(sending)
  }

  return (
    <DropdownMenuItem
      disabled={disabled}
      onSelect={handleSend}
      title={primary}
      className="min-w-[240px] gap-2 rounded-[7px] px-2 py-1.5 text-[12px] leading-5 font-medium"
    >
      <Bot className="size-3.5 shrink-0 text-primary" />
      <span className="grid max-w-[300px] min-w-0 flex-1 text-left">
        <span className="truncate">{primary}</span>
        <span className="truncate text-[11px] font-normal text-muted-foreground">{secondary}</span>
      </span>
    </DropdownMenuItem>
  )
}
