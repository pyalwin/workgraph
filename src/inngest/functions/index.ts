import {manualSync} from './manual-sync';
import { legacyAgentEnabled } from '@/lib/legacy-agent';
import { briefingRefresh, briefingMaintenance } from './briefing';
import { briefingEnabled } from '@/lib/briefing/config';
/**
 * Registry of every Inngest function. Add new functions here so they're
 * picked up by the /api/inngest serve handler.
 */
import { heartbeat } from './heartbeat';
import { jiraSyncTick, jiraSyncWorkspace } from './jira-sync';
import { connectorSyncWorkspace } from './connector-sync';
import { anomalyScan } from './anomalies';
import { projectSummaryRegen } from './project-summary';
import { projectActionsRefresh } from './project-actions';
import { projectReadmeRefresh } from './project-readme';
import { projectOkrsRefresh } from './project-okrs';
import { githubTrailsRefreshWorkspace, issuePrSummaryRefresh, unmatchedPrAiMatcher } from './github-trails';
import { chunkEmbedRun } from './chunk-embed';
import { almanacFanOutSections, almanacAssemble, almanacHandleJobFailure } from './almanac';
import { projectBacklogRefresh } from './project-backlog';
import {
  gmailEnrichOrchestrator,
  gmailEnrichWaveComplete,
} from './gmail-enrich';

export const functions = [
  manualSync,
  ...(briefingEnabled() ? [briefingRefresh, briefingMaintenance] : []),
  heartbeat,
  jiraSyncTick,
  jiraSyncWorkspace,
  connectorSyncWorkspace,
  anomalyScan,
  projectSummaryRegen,
  projectActionsRefresh,
  projectReadmeRefresh,
  projectOkrsRefresh,
  githubTrailsRefreshWorkspace,
  issuePrSummaryRefresh,
  unmatchedPrAiMatcher,
  chunkEmbedRun,
  ...(legacyAgentEnabled ? [almanacFanOutSections, almanacAssemble, almanacHandleJobFailure, projectBacklogRefresh] : []),
  gmailEnrichOrchestrator,
  gmailEnrichWaveComplete,
];
