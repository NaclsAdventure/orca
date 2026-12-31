import { ipcRenderer } from 'electron'
import {
  WORKFLOW_BOARD_SNAPSHOT_CHANNEL,
  WORKFLOW_CONFIG_INIT_CHANNEL,
  WORKFLOW_CONFIG_READ_CHANNEL,
  WORKFLOW_CONFIG_SAVE_CHANNEL,
  type WorkflowBoardSnapshot,
  type WorkflowConfigReadResult,
  type WorkflowConfigSaveResult
} from '#shared/workflow-config/workflow-config-contract'

export type WorkflowBoardApi = {
  getSnapshot: () => Promise<WorkflowBoardSnapshot>
  readConfig: () => Promise<WorkflowConfigReadResult>
  saveConfig: (rawText: string) => Promise<WorkflowConfigSaveResult>
  initConfig: () => Promise<WorkflowConfigSaveResult>
}

export const workflowBoardApi: WorkflowBoardApi = {
  getSnapshot: () => ipcRenderer.invoke(WORKFLOW_BOARD_SNAPSHOT_CHANNEL),
  readConfig: () => ipcRenderer.invoke(WORKFLOW_CONFIG_READ_CHANNEL),
  saveConfig: (rawText) => ipcRenderer.invoke(WORKFLOW_CONFIG_SAVE_CHANNEL, rawText),
  initConfig: () => ipcRenderer.invoke(WORKFLOW_CONFIG_INIT_CHANNEL)
}
