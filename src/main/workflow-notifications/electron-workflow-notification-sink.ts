import { app, Notification } from 'electron'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { showDesktopNotification } from '../notifications/desktop-notification'
import { routeBotOpenInMain } from '../window/ownership/bot-open-routing'
import {
  registerWorkflowNotificationSink,
  resolveWorkflowClickAction,
  type WorkflowClickLookup,
  type WorkflowNotificationClickTarget,
  type WorkflowNotificationPayload
} from './workflow-desktop-notifier'

const liveNotifications = new Set<Notification>()

async function openClickTarget(
  target: WorkflowNotificationClickTarget,
  lookup: WorkflowClickLookup,
  openWorkflowBoard: () => void
): Promise<void> {
  const action = await resolveWorkflowClickAction(target, lookup)
  if (action.kind === 'bot-item') {
    await routeBotOpenInMain({
      hostId: LOCAL_EXECUTION_HOST_ID,
      homeWorkspaceKey: action.homeWorkspaceKey,
      botId: action.botId,
      target: { kind: 'item', uid: action.itemUid }
    }).catch((error: unknown) =>
      console.warn('[workflow-notifications] failed to navigate to bot item', error)
    )
    return
  }
  if (action.kind === 'bot-chat') {
    await routeBotOpenInMain({
      hostId: LOCAL_EXECUTION_HOST_ID,
      homeWorkspaceKey: action.homeWorkspaceKey,
      botId: action.botId,
      target: { kind: 'chat', sessionId: action.sessionId }
    }).catch((error: unknown) =>
      console.warn('[workflow-notifications] failed to navigate to bot chat', error)
    )
    return
  }
  openWorkflowBoard()
}

export function installElectronWorkflowNotificationSink(deps: {
  lookup: WorkflowClickLookup
  openWorkflowBoard: () => void
}): void {
  registerWorkflowNotificationSink((payload: WorkflowNotificationPayload) => {
    if (
      process.env.VITEST ||
      process.env.ORCA_HEADLESS === '1' ||
      !app?.isReady?.() ||
      !Notification.isSupported()
    ) {
      return
    }
    const notification = new Notification({
      title: payload.title,
      body: payload.body
    })
    liveNotifications.add(notification)
    const release = (): void => {
      liveNotifications.delete(notification)
    }
    notification.on('click', () => {
      void openClickTarget(payload.target, deps.lookup, deps.openWorkflowBoard)
      release()
    })
    notification.on('close', release)
    notification.on('failed', release)
    void showDesktopNotification(notification)
  })
}
