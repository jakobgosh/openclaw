import type { OpenClawConfig } from "../../config/config.js";
import { isOneShotThinkMessage } from "../command-detection.js";
import type { MsgContext } from "../templating.js";
import type { ThinkLevel } from "../thinking.js";
import { stripMentions, stripStructuralPrefixes } from "./mentions.js";

function stripLeadingMentionPunctuationBeforeCommand(text: string): string {
  return text.replace(/^[\s,.;:!?，。！？、:：'"()[\]{}-]+(?=\/)/u, "").trimStart();
}

export function resolveOneShotThinkLevel(params: {
  commandText: string;
  ctx: MsgContext;
  cfg: OpenClawConfig;
  agentId?: string;
  isGroup: boolean;
  hasThinkDirective: boolean;
  thinkLevel?: ThinkLevel;
}): ThinkLevel | undefined {
  if (!params.hasThinkDirective || params.thinkLevel === undefined) {
    return undefined;
  }

  // `/think <level> <body>` must still be recognized after mention stripping, even when
  // the mention leaves punctuation like `@bot, /think high ...`.
  const oneShotCandidate = stripStructuralPrefixes(params.commandText);
  const oneShotCandidateNoMentions = params.isGroup
    ? stripMentions(oneShotCandidate, params.ctx, params.cfg, params.agentId)
    : oneShotCandidate;
  const normalizedOneShotCandidate = stripLeadingMentionPunctuationBeforeCommand(
    oneShotCandidateNoMentions,
  );

  return isOneShotThinkMessage(normalizedOneShotCandidate, {
    botUsername: params.ctx.BotUsername,
  })
    ? params.thinkLevel
    : undefined;
}
