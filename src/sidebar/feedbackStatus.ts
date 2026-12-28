import {
  getFeedbackStatus,
  onFeedbackStatusChanged,
} from "../util/feedbackForwarder.js";
import type { SidebarProvider } from "./SidebarProvider.js";

export function connectFeedbackStatus(sidebar: SidebarProvider) {
  sidebar.setFeedbackStatusLookup(getFeedbackStatus);
  return onFeedbackStatusChanged(() => sidebar.refreshVisibleFeedback());
}
