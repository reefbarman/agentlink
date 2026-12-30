import {
  DEFAULT_DIAGNOSTIC_DELAY_MS,
  evaluateWriteAuthorization,
  type EditReviewParams,
  type EditReviewProvider,
  type EditReviewResult,
  type WriteApprovalPolicyProvider,
  type WriteApprovalPromptEvent,
  type WriteApprovalQuery,
  type WriteAuthorizationDecision,
} from "../core/capabilities/editReview.js";

export interface SingleFileReviewProviders {
  writeApprovalPolicyProvider?: WriteApprovalPolicyProvider;
  onApprovalPrompt?: (event: WriteApprovalPromptEvent) => void;
  prepareOneShotAuthorization?: EditReviewParams["prepareOneShotAuthorization"];
  diagnosticDelay?: number;
}

type SingleFileReview = Pick<
  EditReviewParams,
  | "content"
  | "saveWithoutFormatting"
  | "approvalPanel"
  | "onApprovalRequest"
  | "allowCreate"
  | "operation"
  | "prepareContent"
> & {
  query: WriteApprovalQuery;
  providers: SingleFileReviewProviders;
  reviewProvider: EditReviewProvider;
};

export async function reviewSingleFile({
  query,
  providers,
  reviewProvider,
  ...edit
}: SingleFileReview): Promise<{
  result: EditReviewResult;
  appliedAuthorization: WriteAuthorizationDecision | undefined;
}> {
  const { sessionId, absolutePath, relativePath, inWorkspace } = query;
  const authorization = evaluateWriteAuthorization(
    providers.writeApprovalPolicyProvider,
    { ...query },
  );
  const auto = authorization.allowed;
  const prompt = auto ? undefined : { authorization, ...query };
  const result = await reviewProvider.reviewAndApply({
    ...edit,
    mode: auto ? "auto" : "interactive",
    sessionId,
    absolutePath,
    relativePath,
    outsideWorkspace: !inWorkspace,
    diagnosticDelay: providers.diagnosticDelay ?? DEFAULT_DIAGNOSTIC_DELAY_MS,
    prepareOneShotAuthorization: providers.prepareOneShotAuthorization,
    ...(prompt
      ? { onApprovalPresented: () => providers.onApprovalPrompt?.(prompt) }
      : {}),
  });

  if (!auto && result.decision && result.decision !== "reject") {
    providers.writeApprovalPolicyProvider?.recordDecision({
      decision: result.decision,
      sessionId,
      absolutePath,
      relativePath,
      inWorkspace,
      writeApprovalResponse: result.writeApprovalResponse,
    });
  }

  let appliedAuthorization = result.authorization;
  if (!appliedAuthorization && auto) {
    appliedAuthorization = authorization;
  } else if (!appliedAuthorization && result.decision) {
    appliedAuthorization = {
      allowed: result.decision !== "reject",
      basis: "human",
      decision: result.decision,
    };
  }
  return { result, appliedAuthorization };
}
