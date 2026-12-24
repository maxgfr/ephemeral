// Host-side aggregator. The presenter's browser is the single source of truth:
// it counts one vote per participant, collects questions and upvotes, and
// turns all of it into a snapshot that gets signed and broadcast. Pure and
// serializable.
//
// A participant is keyed by `identify(peerId, voter)`: the stable voter id a
// phone keeps in localStorage when it sends one, otherwise the peerId. That
// way a reload (new peerId) replaces a vote instead of adding one.

import { randomId } from '../core/ids.js'
import { MAX_PAYLOAD, MAX_PER_PEER, MAX_QUESTIONS } from './validate.js'

// Room for what the presenter's page adds to a snapshot (session, `more`).
const ENVELOPE = 200

export function createStore(saved = {}) {
  const ok = v => (Array.isArray(v) ? v : [])
  let seq = Number.isInteger(saved.seq) && saved.seq >= 0 ? saved.seq : 0
  let pollCount = Number.isInteger(saved.pollCount) ? saved.pollCount : 0
  let poll = saved.poll && Array.isArray(saved.poll.options) ? { ...saved.poll } : null
  const votes = new Map(ok(saved.votes)) // participant -> option, current poll only
  const history = [...ok(saved.history)] // finished polls, all of them: the CSV lists every poll
  const peerVoter = new Map() // connected peerId -> its participant key, fixed once seen
  const questions = new Map()
  for (const q of ok(saved.questions)) {
    if (q && typeof q.id === 'string') questions.set(q.id, { ...q, upvoters: new Set(ok(q.upvoters)) })
  }

  const asked = by => [...questions.values()].filter(q => q.by === by).length
  const tallyOf = p => {
    const t = new Array(p?.options.length ?? 0).fill(0)
    for (const o of votes.values()) if (o < t.length) t[o] += 1
    return t
  }
  const archive = () => {
    if (!poll) return
    history.push({ id: poll.id, question: poll.question, options: [...poll.options], tally: tallyOf(poll) })
  }

  return {
    // The key a participant's votes, questions and upvotes are filed under.
    // One per connection: returns null when a peer comes up with another voter
    // id, and leaving it out later changes nothing.
    identify(peerId, voter) {
      const who = peerVoter.get(peerId) ?? voter ?? peerId
      if (voter && voter !== who) return null
      peerVoter.set(peerId, who)
      return who
    },
    // Once a peer left. Whoever comes back under its peer ID, which anyone can
    // announce, then speaks for itself: nobody gets locked out in advance.
    forget(peerId) {
      peerVoter.delete(peerId)
    },

    openPoll(question, options) {
      archive()
      pollCount += 1
      // Phones remember their votes by poll ID. The random part keeps them from
      // taking this poll for one that a reload lost, if the browser did not save it.
      poll = { id: `p${pollCount}x${randomId(4)}`, question, options: [...options], open: true }
      votes.clear()
      return { ...poll }
    },
    closePoll() {
      if (poll) poll.open = false
    },
    reopenPoll() {
      if (poll) poll.open = true
    },
    clearPoll() {
      archive()
      poll = null
      votes.clear()
    },
    get poll() {
      return poll && { ...poll }
    },

    vote(who, { pollId, option }) {
      if (!poll?.open || pollId !== poll.id || option >= poll.options.length) return false
      if (votes.get(who) === option) return false
      votes.set(who, option)
      return true
    },

    // Whether this very vote is in the tally.
    counted(who, { pollId, option }) {
      return poll?.id === pollId && votes.get(who) === option
    },

    tally() {
      return tallyOf(poll)
    },

    history() {
      return history.map(p => ({ ...p, options: [...p.options], tally: [...p.tally] }))
    },

    ask(who, { id, text }) {
      if (questions.has(id) || questions.size >= MAX_QUESTIONS || asked(who) >= MAX_PER_PEER) return false
      questions.set(id, { id, text, by: who, at: Date.now(), upvoters: new Set(), answered: false, hidden: false })
      return true
    },

    upvote(who, { questionId }) {
      const q = questions.get(questionId)
      if (!q || q.hidden || q.upvoters.has(who)) return false
      q.upvoters.add(who)
      return true
    },

    // Whether this participant's upvote is in the count.
    upvoted(who, { questionId }) {
      return questions.get(questionId)?.upvoters.has(who) ?? false
    },

    setAnswered(id, answered) {
      const q = questions.get(id)
      if (q) q.answered = answered
    },
    setHidden(id, hidden) {
      const q = questions.get(id)
      if (q) q.hidden = hidden
    },
    clearQuestions() {
      questions.clear()
    },

    // What the audience sees. Increments seq; never includes peer IDs. Phones
    // refuse a state over MAX_PAYLOAD: past it, the last questions of the list
    // stay on the presenter's screen, and `more` says how many.
    snapshot() {
      seq += 1
      const list = [...questions.values()]
        .filter(q => !q.hidden)
        .sort((a, b) => a.answered - b.answered || b.upvoters.size - a.upvoters.size || a.at - b.at)
        .map(q => ({ id: q.id, text: q.text, votes: q.upvoters.size, answered: q.answered }))
      const state = { seq, poll: poll && { ...poll }, tally: this.tally(), questions: [] }
      let room = MAX_PAYLOAD - ENVELOPE - JSON.stringify(state).length
      for (const q of list) {
        room -= JSON.stringify(q).length + 1
        if (room < 0) return { ...state, more: list.length - state.questions.length }
        state.questions.push(q)
      }
      return state
    },

    // Host-only view, hidden questions included (for moderation).
    allQuestions() {
      return [...questions.values()]
        .sort((a, b) => a.hidden - b.hidden || a.answered - b.answered || b.upvoters.size - a.upvoters.size || a.at - b.at)
        .map(q => ({ id: q.id, text: q.text, votes: q.upvoters.size, answered: q.answered, hidden: q.hidden }))
    },

    toJSON() {
      return {
        seq,
        pollCount,
        poll,
        votes: [...votes],
        history,
        questions: [...questions.values()].map(q => ({ ...q, upvoters: [...q.upvoters] })),
      }
    },
  }
}
