/**
 * Opens Robin's chat panel (AssistantDrawer) from anywhere on the page, such
 * as the help button's row, without the two sharing state.
 */
export const OPEN_ASSISTANT_EVENT = 'robin:open'

export function openAssistant() {
  window.dispatchEvent(new Event(OPEN_ASSISTANT_EVENT))
}
