// For You feed routing policy, non-duplicative passive extraction gate, and
// per-agent bounded delivery state machine: gdp-wired decisions and rules
// proven against every invariant, with broken variants refused and held to
// the production code in daemon/src/feed-policy.ts.

import {bool, fun, max, min, nat, oneOf, rule, when} from 'gdp-wired'
import {timelineTier, timelineOrder} from '../src/feed-order.ts'
import {imageBatch} from '../src/feed-images.ts'
import * as FP from '../src/feed-policy.ts'
import type {AgentDeliveryOp, ExplicitTarget, FeedKind, FeedPostStatus, FeedUrgency} from '../src/feed-policy.ts'
import type {Entry} from './kit.ts'

const STATUSES = ['open', 'resolved', 'superseded', 'dismissed'] as const
const TARGETS = ['none', 'direct', 'broadcast'] as const
const KINDS = ['decision', 'review', 'blocker', 'discovery', 'update', 'question'] as const
const TIERS = ['ignore', 'queue', 'urgent'] as const
const DELIVERY_OPS = ['arrive_queue', 'arrive_urgent', 'pop_feed', 'new_turn', 'hook_piggyback', 'idle_nudge'] as const

type RouteFault =
  | 'none'
  | 'notify_author'
  | 'enqueue_duplicate'
  | 'enqueue_closed'
  | 'drop_direct_mention'
  | 'interrupt_on_queue'
  | 'enqueue_ignore'

const routeFun = (fault: RouteFault = 'none') =>
  fun('feed route')
    .inputs({
      isAuthor: bool,
      status: oneOf(...STATUSES),
      isDuplicate: bool,
      explicitTarget: oneOf(...TARGETS),
      isUserSubscriber: bool,
      postKind: oneOf(...KINDS),
      modelTier: oneOf(...TIERS),
    })
    .returns((i) => {
      const authorBlocked = fault === 'notify_author' ? i.isAuthor.and(i.isAuthor.not()) : i.isAuthor
      const closedBlocked = fault === 'enqueue_closed' ? i.status.is('open').and(i.status.is('open').not()) : i.status.is('open').not()
      const dupBlocked = fault === 'enqueue_duplicate' ? i.isDuplicate.and(i.isDuplicate.not()) : i.isDuplicate
      const blocked = authorBlocked.or(closedBlocked).or(dupBlocked)

      const isDirect = fault === 'drop_direct_mention' ? i.explicitTarget.is('direct').and(i.modelTier.is('ignore').not()) : i.explicitTarget.is('direct')
      const isBroadcast = i.explicitTarget.is('broadcast')
      const userDecision = i.isUserSubscriber.and(i.postKind.is('decision')).and(i.modelTier.is('ignore').not())
      const modelRelevant = fault === 'enqueue_ignore' ? i.modelTier.is('ignore').or(i.modelTier.is('ignore').not()) : i.modelTier.is('ignore').not()

      const enqueue = blocked.not().and(isDirect.or(isBroadcast).or(modelRelevant))
      const urgent = blocked.not().and(
        isDirect
          .or(isBroadcast.and(i.modelTier.is('urgent')))
          .or(isDirect.not().and(isBroadcast.not()).and(userDecision.or(i.modelTier.is('urgent')))),
      )
      const queue = enqueue.and(urgent.not())
      const interrupt = fault === 'interrupt_on_queue' ? enqueue : urgent
      return {enqueue, urgent, queue, interrupt}
    })

const route = routeFun()

const authorNeverNotified = route.law(
  'author_never_notified: an author never receives their own post',
  ({isAuthor}) => [isAuthor],
  ({enqueue, interrupt}) => enqueue.not().and(interrupt.not()),
)

const duplicateNeverEnqueued = route.law(
  'duplicate_never_enqueued: a duplicate post is never enqueued',
  ({isDuplicate}) => [isDuplicate],
  ({enqueue, interrupt}) => enqueue.not().and(interrupt.not()),
)

const closedNeverEnqueued = route.law(
  'closed_never_enqueued: resolved, superseded, or dismissed posts never enqueue',
  ({status}) => [status.is('open').not()],
  ({enqueue, interrupt}) => enqueue.not().and(interrupt.not()),
)

const directAlwaysUrgent = route.law(
  'direct_mention_always_urgent: an open non-duplicate direct mention always enqueues urgently',
  ({isAuthor, status, isDuplicate, explicitTarget}) => [isAuthor.not(), status.is('open'), isDuplicate.not(), explicitTarget.is('direct')],
  ({enqueue, urgent, interrupt}) => enqueue.and(urgent).and(interrupt),
)

const ignoreNeverEnqueues = route.law(
  'ignore_never_enqueues: an unscoped post judged ignore never enqueues',
  ({explicitTarget, modelTier}) => [explicitTarget.is('none'), modelTier.is('ignore')],
  ({enqueue, interrupt}) => enqueue.not().and(interrupt.not()),
)

const onlyUrgentInterrupts = route.law(
  'only_urgent_interrupts: routine queued updates never interrupt',
  () => [],
  ({interrupt, urgent, enqueue}) => interrupt.implies(enqueue.and(urgent)),
)

const routeHeld = () =>
  route.compare(({isAuthor, status, isDuplicate, explicitTarget, isUserSubscriber, postKind, modelTier}) => {
    const r = FP.decideFeedRoute({
      isAuthor,
      status: status as FeedPostStatus,
      isDuplicate,
      explicitTarget: explicitTarget as ExplicitTarget,
      isUserSubscriber,
      postKind: postKind as FeedKind,
      modelTier: modelTier as FeedUrgency,
    })
    return {
      enqueue: r.enqueue,
      urgent: r.urgency === 'urgent',
      queue: r.urgency === 'queue',
      interrupt: r.interrupt,
    }
  })

// Passive extraction non-duplication gate
type PassiveFault = 'none' | 'duplicate_explicit' | 'duplicate_open' | 'create_without_signal'

const passiveFun = (fault: PassiveFault = 'none') =>
  fun('passive extract')
    .inputs({
      hasRecentExplicitPost: bool,
      sameTurnSig: bool,
      alreadyCoveredByOpenPost: bool,
      hasDecisionForUser: bool,
      hasArtifactReview: bool,
      hasCrossAgentSignal: bool,
    })
    .returns((i) => {
      const explicitBlocked = fault === 'duplicate_explicit' ? i.hasRecentExplicitPost.and(i.hasRecentExplicitPost.not()) : i.hasRecentExplicitPost
      const coveredBlocked = fault === 'duplicate_open' ? i.alreadyCoveredByOpenPost.and(i.alreadyCoveredByOpenPost.not()) : i.alreadyCoveredByOpenPost
      const sup = explicitBlocked.or(i.sameTurnSig).or(coveredBlocked)
      const anySignal =
        fault === 'create_without_signal'
          ? i.hasDecisionForUser.or(i.hasDecisionForUser.not())
          : i.hasDecisionForUser.or(i.hasArtifactReview).or(i.hasCrossAgentSignal)
      const create = sup.not().and(anySignal)
      const forUser = create.and(i.hasDecisionForUser.or(i.hasArtifactReview))
      return {create, forUser}
    })

const passive = passiveFun()

const neverDupExplicit = passive.law(
  'passive_never_duplicates_explicit: passive extraction stays silent after an explicit post',
  ({hasRecentExplicitPost}) => [hasRecentExplicitPost],
  ({create}) => create.not(),
)

const neverDupCovered = passive.law(
  'passive_never_duplicates_open: passive extraction stays silent when covered by an open post',
  ({alreadyCoveredByOpenPost}) => [alreadyCoveredByOpenPost],
  ({create}) => create.not(),
)

const passiveRequiresSignal = passive.law(
  'passive_requires_signal: passive extraction never posts without a decision, review, or cross-agent signal',
  ({hasDecisionForUser, hasArtifactReview, hasCrossAgentSignal}) => [hasDecisionForUser.not(), hasArtifactReview.not(), hasCrossAgentSignal.not()],
  ({create}) => create.not(),
)

const passiveHeld = () =>
  passive.compare((i) => {
    const r = FP.decidePassivePost(i)
    return {create: r.create, forUser: r.forUser}
  })

// Per-agent bounded delivery state machine
type DeliveryFault = 'none' | 'unbounded_nudges' | 'pop_keeps_unread'

const deliveryRule = (fault: DeliveryFault = 'none') =>
  rule('agent feed delivery')
    .inputs({op: oneOf(...DELIVERY_OPS)})
    .state({unread: 0, urgent: 0, nudgesThisTurn: 0, pendingHint: bool.from(false)})
    .step(({op, unread, urgent, nudgesThisTurn, pendingHint}) => {
      const nextUnread = min(FP.MAX_AGENT_QUEUE, unread.plus(1))
      const canNudge = unread.gt(0).and(fault === 'unbounded_nudges' ? unread.gt(0) : nudgesThisTurn.lt(FP.MAX_NUDGES_PER_TURN))
      const isPop = op.is('pop_feed')
      const isNewTurn = op.is('new_turn')
      const isNudge = op.is('hook_piggyback').or(op.is('idle_nudge'))
      return {
        unread: when(
          op.is('arrive_queue').or(op.is('arrive_urgent')),
          nextUnread,
          when(isPop, fault === 'pop_keeps_unread' ? unread : 0, unread),
        ),
        urgent: when(
          op.is('arrive_urgent'),
          min(nextUnread, urgent.plus(1)),
          when(
            op.is('arrive_queue'),
            min(urgent, nextUnread),
            when(isPop, fault === 'pop_keeps_unread' ? urgent : 0, min(urgent, unread)),
          ),
        ),
        nudgesThisTurn: when(
          isNewTurn,
          0,
          when(isNudge.and(canNudge), nudgesThisTurn.plus(1), nudgesThisTurn),
        ),
        pendingHint: op
          .is('arrive_queue')
          .or(op.is('arrive_urgent'))
          .or(isPop.not().and(isNudge.and(canNudge).not()).and(unread.gt(0)).and(pendingHint)),
      }
    })

const delivery = deliveryRule()
const queueBounded = delivery.law('agent_queue_bounded: unread count never exceeds MAX_AGENT_QUEUE', ({unread}) => unread.atMost(FP.MAX_AGENT_QUEUE))
const urgentAtMostUnread = delivery.law('urgent_at_most_unread: urgent count never exceeds unread count', ({urgent, unread}) => urgent.atMost(unread))
const nudgesBounded = delivery.law('nudges_per_turn_bounded: nudgesThisTurn never exceeds MAX_NUDGES_PER_TURN', ({nudgesThisTurn}) => nudgesThisTurn.atMost(FP.MAX_NUDGES_PER_TURN))
const popClearsUnread = delivery.stepLaw(
  'pop_clears_unread: popping the feed always clears unread and urgent counts',
  (_before, after) => after.unread.eq(0).and(after.urgent.eq(0)).and(after.pendingHint.not()),
  (before) => before.op.is('pop_feed'),
)

const deliveryHeld = () =>
  delivery.compare(
    {
      init: () => ({...FP.EMPTY_AGENT_DELIVERY}),
      step: (_params, st, {op}) => FP.stepAgentDelivery(st as FP.AgentDeliveryState, op as AgentDeliveryOp),
    },
    {trials: 400, depth: 20},
  )

const brokenUnbounded = deliveryRule('unbounded_nudges')
const brokenPopKeeps = deliveryRule('pop_keeps_unread')

// -----------------------------------------------------------------------------
// 4. Cross-Mac CRDT feed sync merge (clock-skew-safe monotonic status join)
// -----------------------------------------------------------------------------

const TIME_ORDERS = ['older', 'equal', 'newer'] as const

function syncMergeFun(bug?: 'resurrect_closed' | 'ignore_remote_close' | 'churn_equal') {
  return fun('feed sync merge')
    .inputs({
      localStatus: oneOf(...STATUSES),
      remoteStatus: oneOf(...STATUSES),
      timeOrder: oneOf(...TIME_ORDERS),
    })
    .returns(({localStatus, remoteStatus, timeOrder}) => {
      const same = localStatus.is('open').and(remoteStatus.is('open'))
        .or(localStatus.is('dismissed').and(remoteStatus.is('dismissed')))
        .or(localStatus.is('resolved').and(remoteStatus.is('resolved')))
        .or(localStatus.is('superseded').and(remoteStatus.is('superseded')))
      const localTerm = localStatus.is('dismissed').or(localStatus.is('resolved')).or(localStatus.is('superseded'))
      const remoteTerm = remoteStatus.is('dismissed').or(remoteStatus.is('resolved')).or(remoteStatus.is('superseded'))
      const remoteHigherRank = remoteStatus
        .is('superseded')
        .and(localStatus.is('superseded').not())
        .or(remoteStatus.is('resolved').and(localStatus.is('open').or(localStatus.is('dismissed'))))
        .or(remoteStatus.is('dismissed').and(localStatus.is('open')))

      const alwaysTrue = timeOrder.is('older').or(timeOrder.is('older').not())
      const alwaysFalse = alwaysTrue.not()

      const takeRemote =
        bug === 'churn_equal'
          ? alwaysTrue
          : bug === 'resurrect_closed'
            ? timeOrder.is('newer')
            : bug === 'ignore_remote_close'
              ? alwaysFalse
              : same.and(timeOrder.is('newer'))
                  .or(same.not().and(remoteTerm).and(localTerm.not()))
                  .or(
                    same.not()
                      .and(localTerm.and(remoteTerm).or(localTerm.not().and(remoteTerm.not())))
                      .and(timeOrder.is('newer').or(timeOrder.is('equal').and(remoteHigherRank))),
                  )

      const mergedOpen = takeRemote.and(remoteStatus.is('open')).or(takeRemote.not().and(localStatus.is('open')))
      const mergedDismissed = takeRemote.and(remoteStatus.is('dismissed')).or(takeRemote.not().and(localStatus.is('dismissed')))
      const mergedResolved = takeRemote.and(remoteStatus.is('resolved')).or(takeRemote.not().and(localStatus.is('resolved')))
      const mergedSuperseded = takeRemote.and(remoteStatus.is('superseded')).or(takeRemote.not().and(localStatus.is('superseded')))
      const mergedTerminal = mergedDismissed.or(mergedResolved).or(mergedSuperseded)
      return {takeRemote, mergedOpen, mergedDismissed, mergedResolved, mergedSuperseded, mergedTerminal}
    })
}

const syncMerge = syncMergeFun()

const closedNeverReopens = syncMerge.law(
  'sync_closed_never_reopens: terminal statuses (resolved/dismissed/superseded) are never resurrected back to open',
  ({localStatus, remoteStatus}) => [
    localStatus.is('dismissed').or(localStatus.is('resolved')).or(localStatus.is('superseded'))
      .or(remoteStatus.is('dismissed').or(remoteStatus.is('resolved')).or(remoteStatus.is('superseded'))),
  ],
  ({mergedTerminal, mergedOpen}) => mergedTerminal.and(mergedOpen.not()),
)

const remoteCloseWins = syncMerge.law(
  'sync_remote_close_closes_open: a remote resolved/dismissed/superseded status always closes a local open post',
  ({localStatus, remoteStatus}) => [
    localStatus.is('open'),
    remoteStatus.is('dismissed').or(remoteStatus.is('resolved')).or(remoteStatus.is('superseded')),
  ],
  ({takeRemote, mergedTerminal}) => takeRemote.and(mergedTerminal),
)

const equalSameNoChurn = syncMerge.law(
  'sync_equal_same_idempotent: syncing identical status and timestamp causes zero churn (prevents sync loops)',
  ({localStatus, remoteStatus, timeOrder}) => [
    localStatus.is('open').and(remoteStatus.is('open'))
      .or(localStatus.is('dismissed').and(remoteStatus.is('dismissed')))
      .or(localStatus.is('resolved').and(remoteStatus.is('resolved')))
      .or(localStatus.is('superseded').and(remoteStatus.is('superseded'))),
    timeOrder.is('equal'),
  ],
  ({takeRemote}) => takeRemote.not(),
)

const syncMergeHeld = () =>
  syncMerge.compare(({localStatus, remoteStatus, timeOrder}) => {
    const r = FP.decideFeedSyncMerge({
      localStatus: localStatus as FP.FeedPostStatus,
      remoteStatus: remoteStatus as FP.FeedPostStatus,
      timeOrder: timeOrder as FP.SyncTimeOrder,
    })
    return {
      takeRemote: r.takeRemote,
      mergedOpen: r.status === 'open',
      mergedDismissed: r.status === 'dismissed',
      mergedResolved: r.status === 'resolved',
      mergedSuperseded: r.status === 'superseded',
      mergedTerminal: FP.isTerminalFeedStatus(r.status),
    }
  })

// -----------------------------------------------------------------------------
// 5. Distributed multi-Mac nudge ownership gate
// -----------------------------------------------------------------------------

function distributedNudgeFun(bug?: 'nudge_remote_mac' | 'nudge_closed' | 'nudge_passive' | 'repeat_nudge') {
  return fun('distributed nudge gate')
    .inputs({
      ownsPane: bool,
      isOpen: bool,
      isExplicitPost: bool,
      isAlreadyNudged: bool,
      isActionableUrgent: bool,
    })
    .returns(({ownsPane, isOpen, isExplicitPost, isAlreadyNudged, isActionableUrgent}) => {
      const alwaysTrue = ownsPane.or(ownsPane.not())
      const okOwner = bug === 'nudge_remote_mac' ? alwaysTrue : ownsPane
      const okOpen = bug === 'nudge_closed' ? alwaysTrue : isOpen
      const okExplicit = bug === 'nudge_passive' ? alwaysTrue : isExplicitPost
      const okFresh = bug === 'repeat_nudge' ? alwaysTrue : isAlreadyNudged.not()
      return {shouldNudge: okOwner.and(okOpen).and(okExplicit).and(okFresh).and(isActionableUrgent)}
    })
}

const distributedNudge = distributedNudgeFun()

const remoteMacNeverNudges = distributedNudge.law(
  'remote_mac_never_nudges: a Mac never sends an idle PTY nudge to a pane owned by another Mac',
  ({ownsPane}) => [ownsPane.not()],
  ({shouldNudge}) => shouldNudge.not(),
)

const closedPostNeverNudges = distributedNudge.law(
  'closed_post_never_nudges: resolved, dismissed, or superseded posts never nudge an idle agent',
  ({isOpen}) => [isOpen.not()],
  ({shouldNudge}) => shouldNudge.not(),
)

const passivePostNeverNudges = distributedNudge.law(
  'passive_post_never_nudges: passively extracted posts never send unsolicited PTY nudges',
  ({isExplicitPost}) => [isExplicitPost.not()],
  ({shouldNudge}) => shouldNudge.not(),
)

const nudgeNeverRepeats = distributedNudge.law(
  'nudge_never_repeats: the same post never nudges the same agent twice',
  ({isAlreadyNudged}) => [isAlreadyNudged],
  ({shouldNudge}) => shouldNudge.not(),
)

const distributedNudgeHeld = () =>
  distributedNudge.compare((inp) => ({shouldNudge: FP.decideDistributedNudge(inp as FP.DistributedNudgeInput)}))

// -----------------------------------------------------------------------------
// 6. Feed author session open & reply resume policy
// -----------------------------------------------------------------------------

const SESSION_INTENTS = ['open', 'reply'] as const
const SESSION_LIVE_STATES = ['ready', 'busy', 'offline'] as const

type SessionActionFault =
  | 'none'
  | 'resume_when_live'
  | 'skip_offline_resume'
  | 'interrupt_busy_reply'
  | 'resume_unresumable'

function sessionActionFun(fault: SessionActionFault = 'none') {
  return fun('feed session action')
    .inputs({
      intent: oneOf(...SESSION_INTENTS),
      liveState: oneOf(...SESSION_LIVE_STATES),
      hasResumableTarget: bool,
    })
    .returns(({intent, liveState, hasResumableTarget}) => {
      const isOpen = intent.is('open')
      const isReply = intent.is('reply')
      const isReady = liveState.is('ready')
      const isBusy = liveState.is('busy')
      const isOffline = liveState.is('offline')
      const isLive = isOffline.not()

      const attach =
        fault === 'resume_when_live'
          ? isOpen.and(isReady)
          : isOpen.and(isLive)
      const prompt =
        fault === 'interrupt_busy_reply'
          ? isReply.and(isLive)
          : isReply.and(isReady)
      const enqueue =
        fault === 'interrupt_busy_reply'
          ? isReply.and(isBusy).and(isBusy.not())
          : isReply.and(isBusy)
      const resume =
        fault === 'resume_when_live'
          ? isOffline.and(hasResumableTarget).or(isOpen.and(isBusy))
          : fault === 'skip_offline_resume'
            ? isOffline.and(isOffline.not())
            : fault === 'resume_unresumable'
              ? isOffline
              : isOffline.and(hasResumableTarget)
      const none = attach.not().and(prompt.not()).and(enqueue.not()).and(resume.not())
      return {attach, prompt, enqueue, resume, none}
    })
}

const sessionAction = sessionActionFun()

const liveNeverResumes = sessionAction.law(
  'live_session_never_resumes: a live session (ready or busy) never spawns a duplicate resume',
  ({liveState}) => [liveState.is('offline').not()],
  ({resume}) => resume.not(),
)

const busyReplyAlwaysEnqueues = sessionAction.law(
  'busy_reply_always_enqueues: replying to a busy live session always enqueues without interrupting or spawning',
  ({intent, liveState}) => [intent.is('reply'), liveState.is('busy')],
  ({enqueue, prompt, resume}) => enqueue.and(prompt.not()).and(resume.not()),
)

const readyReplyPrompts = sessionAction.law(
  'ready_reply_prompts_directly: replying to a ready live session delivers directly',
  ({intent, liveState}) => [intent.is('reply'), liveState.is('ready')],
  ({prompt, resume}) => prompt.and(resume.not()),
)

const offlineResumableResumes = sessionAction.law(
  'offline_resumable_always_resumes: opening or replying to an offline resumable session resumes it',
  ({liveState, hasResumableTarget}) => [liveState.is('offline'), hasResumableTarget],
  ({resume}) => resume,
)

const offlineUnresumableNoResume = sessionAction.law(
  'offline_unresumable_never_resumes: an offline session without a resumable target returns none',
  ({liveState, hasResumableTarget}) => [liveState.is('offline'), hasResumableTarget.not()],
  ({none, resume}) => none.and(resume.not()),
)

const sessionActionHeld = () =>
  sessionAction.compare(({intent, liveState, hasResumableTarget}) => {
    const a = FP.decideFeedSessionAction({
      intent: intent as FP.FeedSessionIntent,
      liveState: liveState as FP.FeedSessionLiveState,
      hasResumableTarget,
    })
    return {
      attach: a === 'attach',
      prompt: a === 'prompt',
      enqueue: a === 'enqueue',
      resume: a === 'resume',
      none: a === 'none',
    }
  })

// -----------------------------------------------------------------------------
// 7. Direct feed reply delivery & bounded agent-to-agent auto-resume policy
// -----------------------------------------------------------------------------

type DirectReplyFault =
  | 'none'
  | 'deliver_self'
  | 'repeat_delivered'
  | 'lazy_agent_ready'
  | 'unbounded_agent_resume'
  | 'interrupt_busy'

function directReplyFun(fault: DirectReplyFault = 'none') {
  return fun('direct feed reply delivery')
    .inputs({
      isSelf: bool,
      alreadyDelivered: bool,
      liveState: oneOf(...SESSION_LIVE_STATES),
      hasResumableTarget: bool,
      isUserSender: bool,
      agentAutoResumesInPost: nat,
    })
    .returns(({isSelf, alreadyDelivered, liveState, hasResumableTarget, isUserSender, agentAutoResumesInPost}) => {
      const blocked = (fault === 'deliver_self' ? isSelf.and(isSelf.not()) : isSelf).or(
        fault === 'repeat_delivered' ? alreadyDelivered.and(alreadyDelivered.not()) : alreadyDelivered,
      )
      const isReady = liveState.is('ready')
      const isBusy = liveState.is('busy')
      const isOffline = liveState.is('offline')
      const withinAgentBudget =
        fault === 'unbounded_agent_resume'
          ? isOffline.or(isOffline.not())
          : agentAutoResumesInPost.lt(FP.MAX_AGENT_AUTO_RESUMES_PER_POST)

      const prompt = blocked.not().and(
        fault === 'lazy_agent_ready'
          ? isReady.and(isUserSender)
          : fault === 'interrupt_busy'
            ? isReady.or(isBusy)
            : isReady,
      )
      const queueDirect = blocked.not().and(
        fault === 'lazy_agent_ready'
          ? isBusy.or(isReady.and(isUserSender.not()))
          : fault === 'interrupt_busy'
            ? isBusy.and(isBusy.not())
            : isBusy,
      )
      const resume = blocked.not().and(isOffline).and(hasResumableTarget).and(isUserSender.or(withinAgentBudget))
      const skip = prompt.not().and(queueDirect.not()).and(resume.not())
      return {prompt, queueDirect, resume, skip}
    })
}

const directReply = directReplyFun()

const selfNeverDelivers = directReply.law(
  'self_never_delivers: a sender never delivers their own reply back to themselves',
  ({isSelf}) => [isSelf],
  ({skip}) => skip,
)

const deliveredNeverRepeats = directReply.law(
  'delivered_never_repeats: an already-delivered reply is never re-prompted or re-resumed',
  ({alreadyDelivered}) => [alreadyDelivered],
  ({skip}) => skip,
)

const readyAlwaysPromptsDirectly = directReply.law(
  'ready_reply_always_instant: both user and agent replies prompt a ready recipient immediately',
  ({isSelf, alreadyDelivered, liveState}) => [isSelf.not(), alreadyDelivered.not(), liveState.is('ready')],
  ({prompt}) => prompt,
)

const busyAlwaysQueuesDirect = directReply.law(
  'busy_reply_queues_direct: replies to a busy recipient queue for direct flush without interrupting',
  ({isSelf, alreadyDelivered, liveState}) => [isSelf.not(), alreadyDelivered.not(), liveState.is('busy')],
  ({queueDirect, prompt, resume}) => queueDirect.and(prompt.not()).and(resume.not()),
)

const userOfflineAlwaysResumes = directReply.law(
  'user_offline_always_resumes: user replies to an offline resumable session always auto-resume regardless of agent budget',
  ({isSelf, alreadyDelivered, liveState, hasResumableTarget, isUserSender}) => [
    isSelf.not(),
    alreadyDelivered.not(),
    liveState.is('offline'),
    hasResumableTarget,
    isUserSender,
  ],
  ({resume}) => resume,
)

const agentOfflineWithinBudgetResumes = directReply.law(
  'agent_offline_within_budget_resumes: agent-to-agent replies auto-resume an offline resumable target within budget',
  ({isSelf, alreadyDelivered, liveState, hasResumableTarget, isUserSender, agentAutoResumesInPost}) => [
    isSelf.not(),
    alreadyDelivered.not(),
    liveState.is('offline'),
    hasResumableTarget,
    isUserSender.not(),
    agentAutoResumesInPost.lt(FP.MAX_AGENT_AUTO_RESUMES_PER_POST),
  ],
  ({resume}) => resume,
)

const agentOfflineOverBudgetSkips = directReply.law(
  'agent_offline_over_budget_bounded: agent-to-agent auto-resume halts once per-post budget is reached',
  ({liveState, isUserSender, agentAutoResumesInPost}) => [
    liveState.is('offline'),
    isUserSender.not(),
    agentAutoResumesInPost.atLeast(FP.MAX_AGENT_AUTO_RESUMES_PER_POST),
  ],
  ({resume, skip}) => resume.not().and(skip),
)

const directReplyHeld = () =>
  directReply.compare(({isSelf, alreadyDelivered, liveState, hasResumableTarget, isUserSender, agentAutoResumesInPost}) => {
    const a = FP.decideDirectReplyDelivery({
      isSelf,
      alreadyDelivered,
      liveState: liveState as FP.FeedSessionLiveState,
      hasResumableTarget,
      isUserSender,
      agentAutoResumesInPost,
    })
    return {
      prompt: a === 'prompt',
      queueDirect: a === 'queue_direct',
      resume: a === 'resume',
      skip: a === 'skip',
    }
  })

void max

const fallback = fun('silent local fallback')
  .inputs({requested: nat, verified: nat, sameTarget: bool})
  .returns(({sameTarget}) => ({send: sameTarget}))
const complete = (policy: typeof imageBatch) => policy.law(
  'every requested image must be verified',
  ({requested, verified}) => [requested.eq(verified).not()], ({send}) => send.not(),
)

const pinned = fun('pin pending decisions')
  .inputs({open: bool, read: bool, snoozed: bool, actionable: bool})
  .returns(({open, read, snoozed, actionable}) => ({
    needsAnswer: open.and(actionable),
    priority: open.and(snoozed.not()).and(read.not().or(actionable)),
  }))
const readHistory = (policy: typeof timelineTier) => policy.law(
  'read posts stay in history even when unanswered', ({read}) => [read], ({priority}) => priority.not(),
)
const oldestFirst = fun('oldest first')
  .inputs({a: bool, b: bool, at: nat, bt: nat})
  .returns(({at, bt}) => ({before: at.lt(bt), after: bt.lt(at)}))
const newestFirst = (policy: typeof timelineOrder) => policy.law(
  'newer activity leads within each tier', ({a, b, at, bt}) => [a.iff(b), bt.lt(at)],
  ({before, after}) => before.and(after.not()),
)

export const entries: Entry[] = [
  {
    area: 'continuous feed',
    decisions: [
      readHistory(timelineTier),
      timelineTier.law('only open unsnoozed unread posts lead', () => [],
        ({priority}, {open, snoozed, read}) => priority.iff(open.and(snoozed.not()).and(read.not()))),
      timelineTier.law('reading leaves open questions actionable', () => [],
        ({needsAnswer}, {open, actionable}) => needsAnswer.iff(open.and(actionable))),
      newestFirst(timelineOrder),
      timelineOrder.law('older activity follows within each tier', ({a, b, at, bt}) => [a.iff(b), at.lt(bt)],
        ({before, after}) => after.and(before.not())),
      timelineOrder.law('priority wins regardless of age', ({a, b}) => [a.iff(b).not()],
        ({before, after}, {a, b}) => before.iff(a).and(after.iff(b))),
      timelineOrder.law('equal timestamps in one tier preserve order', ({a, b, at, bt}) => [a.iff(b), at.eq(bt)],
        ({before, after}) => before.not().and(after.not())),
    ],
    broken: [
      {what: 'pinning read decisions', decision: readHistory(pinned)},
      {what: 'reversing recency', decision: newestFirst(oldestFirst)},
    ],
    held: [],
  },
  {
    area: 'feed image transfer',
    decisions: [
      complete(imageBatch),
      imageBatch.law('changed destination blocks delivery', ({sameTarget}) => [sameTarget.not()], ({send}) => send.not()),
      imageBatch.law('complete batch can proceed', ({sameTarget, requested, verified}) => [sameTarget, requested.eq(verified)], ({send}) => send),
    ],
    broken: [{what: 'sending a local path after remote copy failure', decision: complete(fallback)}],
    held: [],
  },
  {
    area: 'for you feed routing',
    decisions: [authorNeverNotified, duplicateNeverEnqueued, closedNeverEnqueued, directAlwaysUrgent, ignoreNeverEnqueues, onlyUrgentInterrupts],
    broken: [
      {what: 'notifying an author about their own post', decision: routeFun('notify_author').law(authorNeverNotified.name, ({isAuthor}) => [isAuthor], ({enqueue, interrupt}) => enqueue.not().and(interrupt.not()))},
      {what: 'enqueuing duplicate posts', decision: routeFun('enqueue_duplicate').law(duplicateNeverEnqueued.name, ({isDuplicate}) => [isDuplicate], ({enqueue, interrupt}) => enqueue.not().and(interrupt.not()))},
      {what: 'enqueuing resolved/superseded posts', decision: routeFun('enqueue_closed').law(closedNeverEnqueued.name, ({status}) => [status.is('open').not()], ({enqueue, interrupt}) => enqueue.not().and(interrupt.not()))},
      {what: 'dropping direct mentions when model says ignore', decision: routeFun('drop_direct_mention').law(directAlwaysUrgent.name, ({isAuthor, status, isDuplicate, explicitTarget}) => [isAuthor.not(), status.is('open'), isDuplicate.not(), explicitTarget.is('direct')], ({enqueue, urgent, interrupt}) => enqueue.and(urgent).and(interrupt))},
      {what: 'interrupting on routine queued updates', decision: routeFun('interrupt_on_queue').law(onlyUrgentInterrupts.name, () => [], ({interrupt, urgent, enqueue}) => interrupt.implies(enqueue.and(urgent)))},
      {what: 'enqueuing unscoped posts judged ignore', decision: routeFun('enqueue_ignore').law(ignoreNeverEnqueues.name, ({explicitTarget, modelTier}) => [explicitTarget.is('none'), modelTier.is('ignore')], ({enqueue, interrupt}) => enqueue.not().and(interrupt.not()))},
    ],
    held: [{against: 'FP.decideFeedRoute (fun.compare, every combination)', run: routeHeld, exhaustive: true}],
  },
  {
    area: 'for you passive extraction',
    decisions: [neverDupExplicit, neverDupCovered, passiveRequiresSignal],
    broken: [
      {what: 'passive extraction duplicating an explicit post', decision: passiveFun('duplicate_explicit').law(neverDupExplicit.name, ({hasRecentExplicitPost}) => [hasRecentExplicitPost], ({create}) => create.not())},
      {what: 'passive extraction duplicating an already-open post', decision: passiveFun('duplicate_open').law(neverDupCovered.name, ({alreadyCoveredByOpenPost}) => [alreadyCoveredByOpenPost], ({create}) => create.not())},
      {what: 'passive extraction creating a post with no signal', decision: passiveFun('create_without_signal').law(passiveRequiresSignal.name, ({hasDecisionForUser, hasArtifactReview, hasCrossAgentSignal}) => [hasDecisionForUser.not(), hasArtifactReview.not(), hasCrossAgentSignal.not()], ({create}) => create.not())},
    ],
    held: [{against: 'FP.decidePassivePost (fun.compare, every combination)', run: passiveHeld, exhaustive: true}],
  },
  {
    area: 'for you agent delivery',
    rule: delivery,
    laws: [queueBounded, urgentAtMostUnread, nudgesBounded],
    steps: [popClearsUnread],
    broken: [
      {
        what: 'unbounded nudges per turn (PTY spam)',
        rule: brokenUnbounded,
        laws: [brokenUnbounded.law('nudges_per_turn_bounded', ({nudgesThisTurn}) => nudgesThisTurn.atMost(FP.MAX_NUDGES_PER_TURN))],
      },
      {
        what: 'popping feed without clearing unread counts',
        rule: brokenPopKeeps,
        laws: [
          brokenPopKeeps.law('agent_queue_bounded', ({unread}) => unread.atMost(FP.MAX_AGENT_QUEUE)),
          brokenPopKeeps.law('urgent_at_most_unread', ({urgent, unread}) => urgent.atMost(unread)),
        ],
        steps: [
          brokenPopKeeps.stepLaw(
            'pop_clears_unread',
            (_before, after) => after.unread.eq(0).and(after.urgent.eq(0)).and(after.pendingHint.not()),
            (before) => before.op.is('pop_feed'),
          ),
        ],
      },
    ],
    held: [{against: 'FP.stepAgentDelivery (rule.compare)', run: deliveryHeld}],
  },
  {
    area: 'for you cross-mac sync',
    decisions: [closedNeverReopens, remoteCloseWins, equalSameNoChurn],
    broken: [
      {
        what: 'resurrecting a resolved post when peer clock is slightly ahead',
        decision: syncMergeFun('resurrect_closed').law(
          closedNeverReopens.name,
          ({localStatus, remoteStatus}) => [
            localStatus.is('dismissed').or(localStatus.is('resolved')).or(localStatus.is('superseded'))
              .or(remoteStatus.is('dismissed').or(remoteStatus.is('resolved')).or(remoteStatus.is('superseded'))),
          ],
          ({mergedTerminal, mergedOpen}) => mergedTerminal.and(mergedOpen.not()),
        ),
      },
      {
        what: 'ignoring a remote resolved/dismissed status',
        decision: syncMergeFun('ignore_remote_close').law(
          remoteCloseWins.name,
          ({localStatus, remoteStatus}) => [
            localStatus.is('open'),
            remoteStatus.is('dismissed').or(remoteStatus.is('resolved')).or(remoteStatus.is('superseded')),
          ],
          ({takeRemote, mergedTerminal}) => takeRemote.and(mergedTerminal),
        ),
      },
      {
        what: 'churning on equal identical sync states (sync loop)',
        decision: syncMergeFun('churn_equal').law(
          equalSameNoChurn.name,
          ({localStatus, remoteStatus, timeOrder}) => [
            localStatus.is('open').and(remoteStatus.is('open'))
              .or(localStatus.is('dismissed').and(remoteStatus.is('dismissed')))
              .or(localStatus.is('resolved').and(remoteStatus.is('resolved')))
              .or(localStatus.is('superseded').and(remoteStatus.is('superseded'))),
            timeOrder.is('equal'),
          ],
          ({takeRemote}) => takeRemote.not(),
        ),
      },
    ],
    held: [{against: 'FP.decideFeedSyncMerge (fun.compare, every combination)', run: syncMergeHeld, exhaustive: true}],
  },
  {
    area: 'for you distributed nudge gate',
    decisions: [remoteMacNeverNudges, closedPostNeverNudges, passivePostNeverNudges, nudgeNeverRepeats],
    broken: [
      {what: 'peer Mac nudging a remote Mac pane', decision: distributedNudgeFun('nudge_remote_mac').law(remoteMacNeverNudges.name, ({ownsPane}) => [ownsPane.not()], ({shouldNudge}) => shouldNudge.not())},
      {what: 'nudging an agent about a resolved post', decision: distributedNudgeFun('nudge_closed').law(closedPostNeverNudges.name, ({isOpen}) => [isOpen.not()], ({shouldNudge}) => shouldNudge.not())},
      {what: 'sending unsolicited PTY nudges for passive posts', decision: distributedNudgeFun('nudge_passive').law(passivePostNeverNudges.name, ({isExplicitPost}) => [isExplicitPost.not()], ({shouldNudge}) => shouldNudge.not())},
      {what: 'nudging the same agent twice for the same post', decision: distributedNudgeFun('repeat_nudge').law(nudgeNeverRepeats.name, ({isAlreadyNudged}) => [isAlreadyNudged], ({shouldNudge}) => shouldNudge.not())},
    ],
    held: [{against: 'FP.decideDistributedNudge (fun.compare, every combination)', run: distributedNudgeHeld, exhaustive: true}],
  },
  {
    area: 'for you feed session resume',
    decisions: [liveNeverResumes, busyReplyAlwaysEnqueues, readyReplyPrompts, offlineResumableResumes, offlineUnresumableNoResume],
    broken: [
      {
        what: 'spawning a duplicate resume while the session is already live',
        decision: sessionActionFun('resume_when_live').law(
          liveNeverResumes.name,
          ({liveState}) => [liveState.is('offline').not()],
          ({resume}) => resume.not(),
        ),
      },
      {
        what: 'refusing to resume an offline resumable session on open or reply',
        decision: sessionActionFun('skip_offline_resume').law(
          offlineResumableResumes.name,
          ({liveState, hasResumableTarget}) => [liveState.is('offline'), hasResumableTarget],
          ({resume}) => resume,
        ),
      },
      {
        what: 'prompting a busy live agent mid-turn instead of enqueuing',
        decision: sessionActionFun('interrupt_busy_reply').law(
          busyReplyAlwaysEnqueues.name,
          ({intent, liveState}) => [intent.is('reply'), liveState.is('busy')],
          ({enqueue, prompt, resume}) => enqueue.and(prompt.not()).and(resume.not()),
        ),
      },
      {
        what: 'attempting to resume an offline session with no resumable target',
        decision: sessionActionFun('resume_unresumable').law(
          offlineUnresumableNoResume.name,
          ({liveState, hasResumableTarget}) => [liveState.is('offline'), hasResumableTarget.not()],
          ({none, resume}) => none.and(resume.not()),
        ),
      },
    ],
    held: [{against: 'FP.decideFeedSessionAction (fun.compare, every combination)', run: sessionActionHeld, exhaustive: true}],
  },
  {
    area: 'for you direct reply delivery',
    decisions: [
      selfNeverDelivers,
      deliveredNeverRepeats,
      readyAlwaysPromptsDirectly,
      busyAlwaysQueuesDirect,
      userOfflineAlwaysResumes,
      agentOfflineWithinBudgetResumes,
      agentOfflineOverBudgetSkips,
    ],
    broken: [
      {
        what: 'delivering a reply back to its own sender',
        decision: directReplyFun('deliver_self').law(
          selfNeverDelivers.name,
          ({isSelf}) => [isSelf],
          ({skip}) => skip,
        ),
      },
      {
        what: 're-delivering a reply already marked delivered',
        decision: directReplyFun('repeat_delivered').law(
          deliveredNeverRepeats.name,
          ({alreadyDelivered}) => [alreadyDelivered],
          ({skip}) => skip,
        ),
      },
      {
        what: 'deferring ready agent-to-agent replies lazily instead of prompting immediately',
        decision: directReplyFun('lazy_agent_ready').law(
          readyAlwaysPromptsDirectly.name,
          ({isSelf, alreadyDelivered, liveState}) => [isSelf.not(), alreadyDelivered.not(), liveState.is('ready')],
          ({prompt}) => prompt,
        ),
      },
      {
        what: 'interrupting a busy agent mid-turn with a direct reply prompt',
        decision: directReplyFun('interrupt_busy').law(
          busyAlwaysQueuesDirect.name,
          ({isSelf, alreadyDelivered, liveState}) => [isSelf.not(), alreadyDelivered.not(), liveState.is('busy')],
          ({queueDirect, prompt, resume}) => queueDirect.and(prompt.not()).and(resume.not()),
        ),
      },
      {
        what: 'allowing unbounded agent-to-agent auto-resume loops',
        decision: directReplyFun('unbounded_agent_resume').law(
          agentOfflineOverBudgetSkips.name,
          ({liveState, isUserSender, agentAutoResumesInPost}) => [
            liveState.is('offline'),
            isUserSender.not(),
            agentAutoResumesInPost.atLeast(FP.MAX_AGENT_AUTO_RESUMES_PER_POST),
          ],
          ({resume, skip}) => resume.not().and(skip),
        ),
      },
    ],
    held: [{against: 'FP.decideDirectReplyDelivery (fun.compare)', run: directReplyHeld}],
  },
]
