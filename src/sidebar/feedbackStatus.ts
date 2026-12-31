import {
  answerFeedbackDecision,
  getFeedbackDecisions,
  getFeedbackStatus,
  onFeedbackStatusChanged,
} from "../util/feedbackForwarder.js";
import type { SidebarProvider } from "./SidebarProvider.js";

export function connectFeedbackStatus(sidebar: SidebarProvider) {
  sidebar.setFeedbackSource({
    status: getFeedbackStatus,
    decisions: getFeedbackDecisions,
    answer: answerFeedbackDecision,
  });
  return onFeedbackStatusChanged(() => sidebar.refreshVisibleFeedback());
}
