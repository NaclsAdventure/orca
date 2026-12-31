import type { HandlerGroup } from '../dispatch/handler-group-manifest'

export const DEVFLOW_HANDLER_GROUP: HandlerGroup = {
  name: 'devflow',
  keys: [
    'devflow dispatch inspect',
    'devflow dispatch ensure',
    'devflow peek',
    'devflow p4 create-cl',
    'devflow p4 guard-check',
    'devflow review-target set',
    'devflow review-target get',
    'devflow review-target clear',
    'devflow workflow-config apply-patch'
  ],
  load: async () => (await import('./devflow-handlers.js')).DEVFLOW_HANDLERS
}
