import { ipcMain, type WebContents } from 'electron'
import {
  WORKFLOW_BOARD_SNAPSHOT_CHANNEL,
  WORKFLOW_CONFIG_INIT_CHANNEL,
  WORKFLOW_CONFIG_READ_CHANNEL,
  WORKFLOW_CONFIG_SAVE_CHANNEL
} from '#shared/workflow-config/workflow-config-contract'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import {
  initSampleWorkflowConfig,
  readWorkflowConfig,
  saveWorkflowConfigText
} from '../workflow-config/workflow-config-store'

export function registerWorkflowBoardIpcHandlers(
  getRuntime: () => OrcaRuntimeService | null,
  isTrustedSender: (sender: WebContents) => boolean
): void {
  ipcMain.handle(WORKFLOW_BOARD_SNAPSHOT_CHANNEL, async (event) => {
    if (!isTrustedSender(event.sender)) {
      throw new Error('Unauthorized workflowBoard:getSnapshot sender')
    }
    const { collectWorkflowBoardSnapshot } = await import('./workflow-board-snapshot')
    return collectWorkflowBoardSnapshot(getRuntime())
  })

  ipcMain.handle(WORKFLOW_CONFIG_READ_CHANNEL, (event) => {
    if (!isTrustedSender(event.sender)) {
      throw new Error('Unauthorized workflowBoard:readConfig sender')
    }
    return readWorkflowConfig()
  })

  ipcMain.handle(WORKFLOW_CONFIG_SAVE_CHANNEL, (event, rawText: unknown) => {
    if (!isTrustedSender(event.sender)) {
      throw new Error('Unauthorized workflowBoard:saveConfig sender')
    }
    if (typeof rawText !== 'string') {
      throw new Error('Invalid workflowBoard:saveConfig payload')
    }
    return saveWorkflowConfigText(rawText)
  })

  ipcMain.handle(WORKFLOW_CONFIG_INIT_CHANNEL, (event) => {
    if (!isTrustedSender(event.sender)) {
      throw new Error('Unauthorized workflowBoard:initConfig sender')
    }
    return initSampleWorkflowConfig()
  })
}
