import { app, Notification } from 'electron'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { showDesktopNotification } from '../notifications/desktop-notification'
import { openAppViewInMainWindow } from '../startup/main-window/main-window-actions'
import { routeBotOpenInMain } from '../window/ownership/bot-open-routing'
import {
  registerWorkflowNotificationSink,
  type WorkflowNotificationClickTarget,
  type WorkflowNotificationPayload
} from './workflow-desktop-notifier'

const liveNotifications = new Set<Notification>()

function openClickTarget(target: WorkflowNotificationClickTarget): void {
  if (target.kind === 'bot-item') {
    void routeBotOpenInMain({
      hostId: LOCAL_EXECUTION_HOST_ID,
      homeWorkspaceKey: target.homeWorkspaceKey,
      botId: target.botId,
      target: { kind: 'item', uid: target.itemUid }
    }).catch((error: unknown) =>
      console.warn('[workflow-notifications] failed to navigate to bot item', error)
    )
    return
  }
  if (target.kind === 'bot-chat') {
    void routeBotOpenInMain({
      hostId: LOCAL_EXECUTION_HOST_ID,
      homeWorkspaceKey: target.homeWorkspaceKey,
      botId: target.botId,
      target: { kind: 'chat', sessionId: target.sessionId }
    }).catch((error: unknown) =>
      console.warn('[workflow-notifications] failed to navigate to bot chat', error)
    )
    return
  }
  openAppViewInMainWindow({ view: 'workflow' })
}

function deliverElectronWorkflowNotification(payload: WorkflowNotificationPayload): void {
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
    openClickTarget(payload.target)
    release()
  })
  notification.on('close', release)
  notification.on('failed', release)
  void showDesktopNotification(notification)
}

export function installElectronWorkflowNotificationSink(): void {
  registerWorkflowNotificationSink(deliverElectronWorkflowNotification)
}
