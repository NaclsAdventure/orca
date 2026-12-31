import React, { useCallback, useEffect, useMemo, useState } from 'react'
import { RefreshCw, X } from 'lucide-react'
import { toast } from 'sonner'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import {
  DEFAULT_WORKFLOW_CONFIG,
  type WorkflowBoardSnapshot
} from '#shared/workflow-config/workflow-config-contract'
import { openBotItem } from '@/components/bots/items/opening/bot-item-open'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { useTranslate } from '@/i18n/use-translate'
import { openOrchestrationDispatch } from '@/lib/agent-session/open/open-agent-message-sender'
import { useNow } from '@/lib/window-activity/use-now'
import { appStoreActions } from '@/store/actions'
import { useAppStateViewActive } from '@/store/retained-views/app-state-view'
import { buildWorkflowBoardViewModel, type WorkerFilterMode } from './workflow-board-view-model'
import {
  ActiveItemsSection,
  LocalConfigSection,
  NeedsYouSection,
  WorkersSection
} from './WorkflowBoardSections'

const EMPTY_SNAPSHOT: WorkflowBoardSnapshot = {
  generatedAt: 0,
  needsYou: [],
  workers: [],
  activeItems: [],
  config: {
    path: '~/.orca/workflow-config.json',
    exists: false,
    config: DEFAULT_WORKFLOW_CONFIG,
    rawText: ''
  }
}

// Keep try/finally outside the React component so React Compiler compiles WorkflowBoardPage with zero bailouts.
async function runWithBusy(
  setBusy: (busy: boolean) => void,
  task: () => Promise<void>
): Promise<void> {
  setBusy(true)
  try {
    await task()
  } finally {
    setBusy(false)
  }
}

export default function WorkflowBoardPage(): React.JSX.Element {
  const t = useTranslate()
  const viewActive = useAppStateViewActive()
  const now = useNow(15_000, viewActive)
  const [snapshot, setSnapshot] = useState<WorkflowBoardSnapshot>(EMPTY_SNAPSHOT)
  const [loading, setLoading] = useState(true)
  const [query, setQuery] = useState('')
  const [workerMode, setWorkerMode] = useState<WorkerFilterMode>('all')
  const [editingConfig, setEditingConfig] = useState(false)
  const [draftConfig, setDraftConfig] = useState('')
  const [savingConfig, setSavingConfig] = useState(false)

  const refresh = useCallback(async () => {
    const api = window.api.workflowBoard
    if (!api) {
      setLoading(false)
      return
    }
    await runWithBusy(setLoading, async () => {
      try {
        setSnapshot(await api.getSnapshot())
      } catch {
        toast.error(
          t('components.workflowBoard.loadFailed', 'Could not load workflow board snapshot.')
        )
      }
    })
  }, [t])

  useEffect(() => {
    void refresh()
  }, [refresh])

  const vm = useMemo(
    () => buildWorkflowBoardViewModel(snapshot, { query, workerMode }),
    [snapshot, query, workerMode]
  )

  const handleInitConfig = async (): Promise<void> => {
    const api = window.api.workflowBoard
    if (!api) {
      return
    }
    await runWithBusy(setSavingConfig, async () => {
      const res = await api.initConfig()
      if (!res.ok) {
        toast.error(res.error)
        return
      }
      setDraftConfig(res.state.rawText)
      setEditingConfig(true)
      toast.success(t('components.workflowBoard.configInitialized', 'Workflow config initialized.'))
      await refresh()
    })
  }

  const handleSaveConfig = async (): Promise<void> => {
    const api = window.api.workflowBoard
    if (!api) {
      return
    }
    await runWithBusy(setSavingConfig, async () => {
      const res = await api.saveConfig(draftConfig)
      if (!res.ok) {
        toast.error(res.error)
        return
      }
      setDraftConfig(res.state.rawText)
      setEditingConfig(false)
      toast.success(
        t('components.workflowBoard.configSaved', 'Workflow config saved and reloaded.')
      )
      await refresh()
    })
  }

  const openItem = (botId: string, uid: string): void => {
    appStoreActions.closeWorkflowPage()
    openBotItem({ id: botId, hostId: LOCAL_EXECUTION_HOST_ID }, uid)
  }

  const openWorker = (dispatchId: string, title: string): void => {
    appStoreActions.closeWorkflowPage()
    void openOrchestrationDispatch(`dispatch:${dispatchId}`, title || dispatchId, {
      kind: 'local'
    })
  }

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col bg-background text-foreground">
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-6 py-4">
        <div className="min-w-0">
          <h1 className="text-base font-semibold tracking-tight">
            {t('components.workflowBoard.title', 'Workflow Board')}
          </h1>
          <p className="text-xs text-muted-foreground">
            {t(
              'components.workflowBoard.subtitle',
              'Decisions waiting on you, live workers, active items, and local hot-reloaded workflow config.'
            )}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Input
            variant="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={t(
              'components.workflowBoard.filterPlaceholder',
              'Filter items or workers…'
            )}
            className="h-8 w-52"
          />
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => void refresh()}
            disabled={loading}
          >
            <RefreshCw className="mr-1.5 size-3.5" />
            {t('components.workflowBoard.refresh', 'Refresh')}
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            onClick={() => appStoreActions.closeWorkflowPage()}
            aria-label={t('components.workflowBoard.close', 'Close workflow board')}
          >
            <X className="size-4" />
          </Button>
        </div>
      </header>

      <div className="scrollbar-sleek grid min-h-0 flex-1 grid-cols-1 gap-4 overflow-y-auto p-6 lg:grid-cols-12">
        <NeedsYouSection items={vm.needsYou} now={now} onOpenItem={openItem} />
        <WorkersSection
          workers={vm.workers}
          liveCount={vm.liveWorkerCount}
          recentCount={vm.recentWorkerCount}
          workerMode={workerMode}
          now={now}
          onWorkerModeChange={setWorkerMode}
          onOpenWorker={openWorker}
        />
        <ActiveItemsSection
          workingItems={vm.workingItems}
          waitingItems={vm.waitingItems}
          now={now}
          onOpenItem={openItem}
        />
        <LocalConfigSection
          config={snapshot.config}
          summary={vm.configSummary}
          editing={editingConfig}
          draft={draftConfig}
          saving={savingConfig}
          onInit={() => void handleInitConfig()}
          onToggleEdit={() => {
            setDraftConfig(snapshot.config.rawText || '{\n  "botFocusEnabled": true\n}\n')
            setEditingConfig((open) => !open)
          }}
          onDraftChange={setDraftConfig}
          onSave={() => void handleSaveConfig()}
        />
      </div>
    </div>
  )
}
