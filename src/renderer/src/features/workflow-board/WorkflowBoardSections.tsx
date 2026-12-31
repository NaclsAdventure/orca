import React from 'react'
import {
  AlertCircle,
  ArrowUpRight,
  Bot,
  Clock,
  Cpu,
  FileCode2,
  Save,
  Settings2,
  Sparkles
} from 'lucide-react'
import type {
  WorkflowBoardActiveItem,
  WorkflowBoardNeedsYouItem,
  WorkflowBoardWorkerItem,
  WorkflowConfigReadResult
} from '#shared/workflow-config/workflow-config-contract'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import {
  formatRelativeDuration,
  type WorkerFilterMode,
  type WorkflowConfigSummary
} from './workflow-board-view-model'

export function NeedsYouSection({
  items,
  now,
  onOpenItem
}: {
  items: readonly WorkflowBoardNeedsYouItem[]
  now: number
  onOpenItem: (botId: string, uid: string) => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <section className="flex flex-col gap-3 rounded-lg border border-border bg-card p-4 lg:col-span-5">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <AlertCircle className="size-4 text-primary" />
          <h2 className="text-sm font-semibold">
            {t('components.workflowBoard.needsYouHeading', 'Needs You')}
          </h2>
        </div>
        <Badge variant="secondary">{items.length}</Badge>
      </div>
      {items.length === 0 ? (
        <p className="py-6 text-center text-xs text-muted-foreground">
          {t('components.workflowBoard.noNeedsYou', 'No decisions waiting on you.')}
        </p>
      ) : (
        <div className="flex flex-col gap-2">
          {items.map((item) => (
            <div
              key={item.uid}
              className="flex flex-col gap-1.5 rounded-md border border-border bg-background/60 p-3"
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
                    <Bot className="size-3.5 shrink-0" />
                    <span className="truncate font-medium text-foreground">{item.botName}</span>
                    <span>#{item.number}</span>
                    <span>·</span>
                    <Clock className="size-3 shrink-0" />
                    <span>{formatRelativeDuration(item.lastActivityAt, now)}</span>
                  </div>
                  <div className="mt-1 truncate text-sm font-medium">{item.title}</div>
                </div>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => onOpenItem(item.botId, item.uid)}
                >
                  {t('components.workflowBoard.openItem', 'Open')}
                  <ArrowUpRight className="ml-1 size-3.5" />
                </Button>
              </div>
              {item.question ? (
                <p className="line-clamp-2 text-xs text-muted-foreground">{item.question}</p>
              ) : null}
            </div>
          ))}
        </div>
      )}
    </section>
  )
}

export function WorkersSection({
  workers,
  liveCount,
  recentCount,
  workerMode,
  now,
  onWorkerModeChange,
  onOpenWorker
}: {
  workers: readonly WorkflowBoardWorkerItem[]
  liveCount: number
  recentCount: number
  workerMode: WorkerFilterMode
  now: number
  onWorkerModeChange: (mode: WorkerFilterMode) => void
  onOpenWorker: (dispatchId: string, title: string) => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <section className="flex flex-col gap-3 rounded-lg border border-border bg-card p-4 lg:col-span-7">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Cpu className="size-4 text-primary" />
          <h2 className="text-sm font-semibold">
            {t('components.workflowBoard.workersHeading', 'Workers')}
          </h2>
          <Badge variant="secondary">
            {liveCount} {t('components.workflowBoard.liveTag', 'live')}
          </Badge>
        </div>
        <div className="flex items-center gap-1">
          <Button
            type="button"
            size="sm"
            variant={workerMode === 'all' ? 'secondary' : 'ghost'}
            onClick={() => onWorkerModeChange('all')}
          >
            {t('components.workflowBoard.filterAll', 'All')} ({liveCount + recentCount})
          </Button>
          <Button
            type="button"
            size="sm"
            variant={workerMode === 'live' ? 'secondary' : 'ghost'}
            onClick={() => onWorkerModeChange('live')}
          >
            {t('components.workflowBoard.filterLive', 'Live')} ({liveCount})
          </Button>
        </div>
      </div>
      {workers.length === 0 ? (
        <p className="py-6 text-center text-xs text-muted-foreground">
          {t('components.workflowBoard.noWorkers', 'No active or recent workers.')}
        </p>
      ) : (
        <div className="flex flex-col gap-2">
          {workers.map((worker) => (
            <div
              key={worker.dispatchId}
              className="flex flex-col gap-1.5 rounded-md border border-border bg-background/60 p-3"
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-1.5 text-xs">
                    <Badge variant={worker.live ? 'default' : 'outline'}>{worker.state}</Badge>
                    {worker.agent ? <Badge variant="secondary">{worker.agent}</Badge> : null}
                    {worker.model ? (
                      <span className="text-muted-foreground">{worker.model}</span>
                    ) : null}
                    {worker.itemNumber !== null ? (
                      <span className="text-muted-foreground">#{worker.itemNumber}</span>
                    ) : null}
                    <span className="text-muted-foreground">
                      {formatRelativeDuration(worker.startedAt, now)}
                    </span>
                  </div>
                  <div className="mt-1 truncate text-sm font-medium">{worker.title}</div>
                  <div className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                    {worker.botName ? <span>{worker.botName}</span> : null}
                    {worker.workspace ? <span>{worker.workspace}</span> : null}
                    <span className="font-mono">{worker.dispatchId}</span>
                  </div>
                </div>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => onOpenWorker(worker.dispatchId, worker.title)}
                >
                  {t('components.workflowBoard.openWorker', 'Jump')}
                  <ArrowUpRight className="ml-1 size-3.5" />
                </Button>
              </div>
              {worker.progressNote ? (
                <p className="truncate text-xs text-muted-foreground">{worker.progressNote}</p>
              ) : null}
            </div>
          ))}
        </div>
      )}
    </section>
  )
}

export function ActiveItemsSection({
  workingItems,
  waitingItems,
  now,
  onOpenItem
}: {
  workingItems: readonly WorkflowBoardActiveItem[]
  waitingItems: readonly WorkflowBoardActiveItem[]
  now: number
  onOpenItem: (botId: string, uid: string) => void
}): React.JSX.Element {
  const t = useTranslate()
  const items = [...workingItems, ...waitingItems]
  return (
    <section className="flex flex-col gap-3 rounded-lg border border-border bg-card p-4 lg:col-span-7">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Sparkles className="size-4 text-primary" />
          <h2 className="text-sm font-semibold">
            {t('components.workflowBoard.activeItemsHeading', 'Active Items')}
          </h2>
        </div>
        <Badge variant="secondary">{items.length}</Badge>
      </div>
      {items.length === 0 ? (
        <p className="py-6 text-center text-xs text-muted-foreground">
          {t('components.workflowBoard.noActiveItems', 'No in-progress or waiting items.')}
        </p>
      ) : (
        <div className="flex flex-col gap-2">
          {items.map((item) => (
            <div
              key={item.uid}
              className="flex items-center justify-between gap-3 rounded-md border border-border bg-background/60 px-3 py-2.5"
            >
              <div className="min-w-0">
                <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
                  <Badge variant={item.status === 'working' ? 'secondary' : 'outline'}>
                    {item.status}
                  </Badge>
                  <span className="font-medium text-foreground">{item.botName}</span>
                  <span>#{item.number}</span>
                  <span>·</span>
                  <span>{formatRelativeDuration(item.lastActivityAt, now)}</span>
                </div>
                <div className="mt-0.5 truncate text-sm font-medium">{item.title}</div>
                {item.waitNote ? (
                  <div className="truncate text-xs text-muted-foreground">{item.waitNote}</div>
                ) : null}
              </div>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => onOpenItem(item.botId, item.uid)}
              >
                <ArrowUpRight className="size-4" />
              </Button>
            </div>
          ))}
        </div>
      )}
    </section>
  )
}

export function LocalConfigSection({
  config,
  summary,
  editing,
  draft,
  saving,
  onInit,
  onToggleEdit,
  onDraftChange,
  onSave
}: {
  config: WorkflowConfigReadResult
  summary: WorkflowConfigSummary
  editing: boolean
  draft: string
  saving: boolean
  onInit: () => void
  onToggleEdit: () => void
  onDraftChange: (value: string) => void
  onSave: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <section className="flex flex-col gap-3 rounded-lg border border-border bg-card p-4 lg:col-span-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Settings2 className="size-4 text-primary" />
          <h2 className="text-sm font-semibold">
            {t('components.workflowBoard.localConfigHeading', 'Local Workflow Config')}
          </h2>
        </div>
        <div className="flex items-center gap-1.5">
          {!config.exists ? (
            <Button type="button" variant="outline" size="sm" disabled={saving} onClick={onInit}>
              <FileCode2 className="mr-1.5 size-3.5" />
              {t('components.workflowBoard.initSample', 'Init sample')}
            </Button>
          ) : null}
          <Button type="button" variant="outline" size="sm" onClick={onToggleEdit}>
            {editing
              ? t('components.workflowBoard.cancelEdit', 'Cancel')
              : t('components.workflowBoard.editConfig', 'Edit JSON')}
          </Button>
        </div>
      </div>

      <div className="truncate rounded bg-muted/50 px-2.5 py-1.5 font-mono text-[11px] text-muted-foreground">
        {config.path}
      </div>

      {config.error ? (
        <div className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">
          {config.error}
        </div>
      ) : null}

      <dl className="grid grid-cols-2 gap-2 text-xs">
        <div className="rounded-md border border-border bg-background/60 p-2.5">
          <dt className="text-muted-foreground">
            {t('components.workflowBoard.focusMode', 'Bot Focus')}
          </dt>
          <dd className="mt-0.5 font-medium">{summary.focusModeLabel}</dd>
        </div>
        <div className="rounded-md border border-border bg-background/60 p-2.5">
          <dt className="text-muted-foreground">
            {t('components.workflowBoard.notifications', 'Notifications')}
          </dt>
          <dd className="mt-0.5 truncate font-medium">
            {summary.notificationsEnabled
              ? summary.activeNotificationChannels.join(', ') ||
                t('components.workflowBoard.none', 'None')
              : t('components.workflowBoard.off', 'Off')}
          </dd>
        </div>
        <div className="rounded-md border border-border bg-background/60 p-2.5">
          <dt className="text-muted-foreground">
            {t('components.workflowBoard.codingRoute', 'Coding route')}
          </dt>
          <dd className="mt-0.5 truncate font-medium">
            {summary.codingRoute ?? t('components.workflowBoard.unset', 'Default')}
          </dd>
        </div>
        <div className="rounded-md border border-border bg-background/60 p-2.5">
          <dt className="text-muted-foreground">
            {t('components.workflowBoard.reviewRoute', 'Review route')}
          </dt>
          <dd className="mt-0.5 truncate font-medium">
            {summary.reviewRoute ?? t('components.workflowBoard.unset', 'Default')}
          </dd>
        </div>
      </dl>

      <div className="flex items-center gap-3 text-xs text-muted-foreground">
        <span>
          {t('components.workflowBoard.checklistCount', 'Checklist: {{count}}', {
            count: summary.checklistCount
          })}
        </span>
        <span>·</span>
        <span>
          {t('components.workflowBoard.extraRulesCount', 'Extra rules: {{count}}', {
            count: summary.extraRulesCount
          })}
        </span>
      </div>

      {editing ? (
        <div className="flex flex-col gap-2">
          <textarea
            value={draft}
            onChange={(event) => onDraftChange(event.target.value)}
            rows={10}
            spellCheck={false}
            className="w-full rounded-md border border-border bg-background p-2.5 font-mono text-xs text-foreground focus:outline-none focus:ring-1 focus:ring-ring"
          />
          <div className="flex justify-end">
            <Button type="button" size="sm" disabled={saving} onClick={onSave}>
              <Save className="mr-1.5 size-3.5" />
              {t('components.workflowBoard.saveConfig', 'Save & reload')}
            </Button>
          </div>
        </div>
      ) : null}
    </section>
  )
}
