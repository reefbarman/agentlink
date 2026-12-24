import type { SessionOutcomeRecorder } from "../telemetry/SessionOutcomeTelemetry.js";
import {
  createActionApprovalReviewer,
  type ActionApprovalReviewer,
} from "./actionApprovalReview.js";
import type { GuardianReviewContextResolver } from "./guardianReview.js";
import {
  createNetworkApprovalReviewer,
  type NetworkApprovalReviewer,
} from "./networkApprovalReview.js";
import type { TypeSafeActionFirstPassOptions } from "./typeSafeActionFirstPass.js";
import { createTypeSafeMcpFirstPass } from "./typeSafeMcpFirstPass.js";
import { createTypeSafeNetworkFirstPass } from "./typeSafeNetworkFirstPass.js";

/**
 * Production composition of the MCP and network reviewers: the optional Jev
 * first pass, then the Guardian, with both timed in the same telemetry.
 */
export function createMcpNetworkReviewers(options: {
  resolveContext: GuardianReviewContextResolver;
  firstPass: Omit<TypeSafeActionFirstPassOptions, "record">;
  record: SessionOutcomeRecorder["record"];
}): {
  networkApprovalReviewer: NetworkApprovalReviewer;
  actionApprovalReviewer: ActionApprovalReviewer;
} {
  const { resolveContext, record } = options;
  const firstPass = { ...options.firstPass, record };
  return {
    networkApprovalReviewer: createNetworkApprovalReviewer({
      resolveContext,
      firstPass: createTypeSafeNetworkFirstPass(firstPass),
      recordGuardianReview: record,
    }),
    actionApprovalReviewer: createActionApprovalReviewer({
      resolveContext,
      mcpFirstPass: createTypeSafeMcpFirstPass(firstPass),
      recordMcpGuardianReview: record,
    }),
  };
}
