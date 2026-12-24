import type { BrowserGatewayService } from "./BrowserGatewayService.js";
import type { ChatViewProvider } from "../agent/ChatViewProvider.js";

export function wireBrowserGatewayApprovalPolicies(
  service: Pick<BrowserGatewayService, "setCommandApprovalPolicyGetters">,
  provider: Pick<ChatViewProvider, "getConfiguredCommandApprovalPolicy">,
): void {
  service.setCommandApprovalPolicyGetters((projectScope) =>
    provider.getConfiguredCommandApprovalPolicy(projectScope),
  );
}
