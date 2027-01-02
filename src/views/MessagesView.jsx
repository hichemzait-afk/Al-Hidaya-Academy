// Conversations. Parents write to their children's teachers or ask the school a question; the
// Principal answers school questions and can follow every teacher conversation and response time.
import { useCallback, useState } from "react";
import { Archive, ArchiveRestore, ChevronLeft, Clock, Lightbulb, MessageCircle, PenLine, Send } from "lucide-react";
import { messagesApi } from "../api/endpoints";
import { isPrincipal, useAuth } from "../auth/context";
import StaffRoom from "../components/StaffRoom";
import { ActionButton, ConfirmStrip, EmptyState, ErrorState, Field, LoadingState, PageHeader, Pill, Segmented } from "../components/ui";
import { cx } from "../lib/cx";
import { useAction, useResource } from "../lib/hooks";
import { ROLE_LABELS } from "../auth/context";
import { formatDateTime, formatHours, plural } from "../lib/domain";

const TABS = ["room", "mine", "feedback", "teachers"];

export default function MessagesView({ notify, navigate, onChanged, params, alerts }) {
  const { user } = useAuth();
  const principal = isPrincipal(user);
  const staff = user.role !== "family";
  // Staff start in the staff room, unless only a conversation has something new.
  const [tab, setTab] = useState(() => {
    if (!staff) return "mine";
    if (TABS.includes(params.get("show"))) return params.get("show");
    return alerts.messages > 0 && !alerts.staff_room ? "mine" : "room";
  });
  const [open, setOpen] = useState(params.get("new") === "feedback" ? "feedback" : null); // thread id, "new" or "feedback"
  const back = () => {
    setOpen(null);
    if (params.has("new")) navigate("messages"); // so the link can open it again
    onChanged();
  };

  if (open === "new") return <NewThread notify={notify} onBack={back} onSent={setOpen} />;
  if (open === "feedback") return <Feedback notify={notify} onBack={back} onSent={setOpen} />;
  if (open) return <Thread id={open} notify={notify} onBack={back} onRead={onChanged} />;
  return (
    <div className="page">
      <PageHeader
        eyebrow="Messages"
        icon={MessageCircle}
        title="Messages"
        description={
          principal
            ? "Questions from parents come to you here. You can also follow teachers' conversations and how quickly they answer."
            : staff
              ? "Talk with your colleagues, parents and the Principal. The Principal can read conversations with parents and between colleagues."
              : "New messages are also sent to your email. The Principal can read conversations between parents and teachers."
        }
        actions={
          <>
            {user.role === "family" && (
              <button type="button" className="btn btn--ghost" onClick={() => setOpen("feedback")}>
                <Lightbulb size={16} aria-hidden="true" />
                Give feedback
              </button>
            )}
            <button type="button" className="btn btn--primary" onClick={() => setOpen("new")}>
              <PenLine size={16} aria-hidden="true" />
              New message
            </button>
          </>
        }
      />
      {staff && (
        <div className="page-tabs">
          <Segmented
            label="Show"
            value={tab}
            onChange={setTab}
            options={[
              { value: "room", label: "Staff room", count: alerts.staff_room || null },
              { value: "mine", label: "My messages", count: alerts.messages || null },
              ...(principal
                ? [
                    { value: "feedback", label: "Feedback" },
                    { value: "teachers", label: "Teachers' conversations" },
                  ]
                : []),
            ]}
          />
        </div>
      )}
      {tab === "room" && <StaffRoom notify={notify} onRead={onChanged} />}
      {tab === "teachers" && <Oversight onOpen={setOpen} notify={notify} />}
      {(tab === "mine" || tab === "feedback") && <MyThreads key={tab} onOpen={setOpen} feedbackOnly={tab === "feedback"} />}
    </div>
  );
}

// Feedback is a message to the Principal whose subject starts like this.
const FEEDBACK = "Feedback: ";
const TOPICS = ["Classes and teaching", "Communication", "Tuition and payments", "This app", "Something else"];

function MyThreads({ onOpen, feedbackOnly }) {
  const [showArchived, setShowArchived] = useState(false);
  const threads = useResource(messagesApi.threads, { interval: 15000 });
  if (threads.loading) return <LoadingState label="Loading messages…" />;
  if (!threads.data) return <ErrorState error={threads.error} onRetry={threads.reload} />;
  const all = feedbackOnly ? threads.data.filter((t) => t.subject.startsWith(FEEDBACK)) : threads.data;
  const archived = all.filter((t) => t.archived);
  const shown = all.filter((t) => !t.archived);
  if (all.length === 0) {
    return (
      <EmptyState icon={feedbackOnly ? Lightbulb : MessageCircle} title={feedbackOnly ? "No feedback yet" : "No messages yet"}>
        {feedbackOnly ? "What parents send with the Give feedback button appears here." : "Start one with the New message button."}
      </EmptyState>
    );
  }
  return (
    <>
      {shown.length > 0 ? <ThreadList threads={shown} onOpen={onOpen} /> : <p className="muted">Nothing here now. The rest is archived.</p>}
      {archived.length > 0 && (
        <div className="section-gap">
          <button type="button" className="btn btn--link" aria-expanded={showArchived} onClick={() => setShowArchived((v) => !v)}>
            {showArchived ? "Hide archived" : `Show archived (${archived.length})`}
          </button>
          {showArchived && (
            <div className="section-gap--sm">
              <ThreadList threads={archived} onOpen={onOpen} />
            </div>
          )}
        </div>
      )}
    </>
  );
}

// The Principal tidies up. At least a school year of messages is always kept.
function OldConversations({ notify, onDeleted }) {
  const [months, setMonths] = useState(12);
  const [sure, setSure] = useState(false);
  const old = useResource(
    useCallback(() => messagesApi.oldCount(months), [months]),
    { interval: 0 }
  );
  const { run, busy } = useAction(notify);
  const count = old.data?.count;
  const what = `${plural(count ?? 0, "conversation")} without a new message for ${months} months`;
  return (
    <section className="panel old-conversations" aria-labelledby="old-title">
      <h2 id="old-title" className="panel__title">
        Delete old conversations
      </h2>
      <p className="panel__subtitle">With parents, teachers and you, feedback included. Nothing from the last 12 months can be deleted.</p>
      <div className="inline-form section-gap--sm">
        <Field label="No new message for">
          <select className="input" value={months} onChange={(e) => (setSure(false), setMonths(Number(e.target.value)))}>
            <option value={12}>12 months</option>
            <option value={24}>2 years</option>
            <option value={36}>3 years</option>
          </select>
        </Field>
        <button type="button" className="btn btn--danger-ghost" disabled={!count} onClick={() => setSure(true)}>
          {count === undefined ? "Counting…" : count === 0 ? "None that old" : `Delete ${plural(count, "conversation")}`}
        </button>
      </div>
      {sure && count > 0 && (
        <ConfirmStrip
          title={`Delete ${what}?`}
          body="They disappear for everyone in them, and teachers' response times no longer count them. This can't be undone."
          confirmLabel="Delete for good"
          busy={busy === "old"}
          onCancel={() => setSure(false)}
          onConfirm={() =>
            run("old", () => messagesApi.deleteOld(months), {
              success: (r) => `${plural(r.removed, "conversation")} deleted.`,
              after: () => {
                setSure(false);
                old.reload();
                onDeleted();
              },
            })
          }
        />
      )}
    </section>
  );
}

function ThreadList({ threads, onOpen }) {
  return (
    <ul className="thread-list">
      {threads.map((t) => (
        <li key={t.id}>
          <button type="button" className={cx("thread", t.unread && "is-unread")} onClick={() => onOpen(t.id)}>
            <span className="thread__main">
              <span className="thread__subject">
                {t.subject}
                {t.unread && <span className="sr-only"> (new)</span>}
              </span>
              <span className="muted">
                {t.kind === "colleague" ? "Between colleagues" : `${t.starter.name} (${ROLE_LABELS[t.starter.role]}) to ${t.to}`}
              </span>
              <span className="thread__preview">{t.preview}</span>
            </span>
            <span className="rows__end">
              <span className="muted">{formatDateTime(t.last_message_at)}</span>
              {t.kind === "colleague" ? null : t.waiting_since ? <Pill tone="warning">Waiting for an answer</Pill> : <Pill tone="success">Answered</Pill>}
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}

const COLLEAGUES = "between colleagues";

function Oversight({ onOpen, notify }) {
  const all = useResource(messagesApi.oversight, { interval: 30000 });
  const [teacher, setTeacher] = useState("");
  if (all.loading) return <LoadingState label="Loading conversations…" />;
  if (!all.data) return <ErrorState error={all.error} onRetry={all.reload} />;
  const { teachers, threads } = all.data;
  if (threads.length === 0) {
    return (
      <>
        <EmptyState icon={MessageCircle} title="No conversations yet">
          Messages between parents and teachers, and between teachers, appear here.
        </EmptyState>
        <OldConversations notify={notify} onDeleted={all.reload} />
      </>
    );
  }
  return (
    <>
      {teachers.length > 0 && <section className="panel section-gap" aria-labelledby="response-title">
        <h2 id="response-title" className="panel__title">
          Response times
        </h2>
        <p className="panel__subtitle">Usual time is the middle value of all their answers, measured from the first unanswered message.</p>
        <ul className="rows">
          {teachers.map((t) => (
            <li key={t.id} className="rows__item">
              <div className="rows__main">
                <p className="rows__title">{t.label}</p>
                <p className="muted">
                  {plural(t.conversations, "conversation")} ·{" "}
                  {t.answers > 0 ? `usually answers in ${formatHours(t.typical_hours)}` : "hasn't answered yet"}
                </p>
              </div>
              {t.waiting > 0 ? (
                <Pill tone={t.longest_wait_hours >= 48 ? "danger" : "warning"}>
                  <Clock size={12} aria-hidden="true" />
                  {t.waiting} waiting, longest {formatHours(t.longest_wait_hours)}
                </Pill>
              ) : (
                <Pill tone="success">All answered</Pill>
              )}
            </li>
          ))}
        </ul>
      </section>}
      <Field label="Conversations" className="page-tabs page-tabs--field">
        <select className="input" value={teacher} onChange={(e) => setTeacher(e.target.value)}>
          <option value="">All</option>
          <option value={COLLEAGUES}>Between colleagues</option>
          {teachers.map((t) => (
            <option key={t.id} value={t.label}>
              With {t.label}
            </option>
          ))}
        </select>
      </Field>
      <ThreadList threads={threads.filter((t) => !teacher || (teacher === COLLEAGUES ? t.kind === "colleague" : t.kind !== "colleague" && t.to === teacher))} onOpen={onOpen} />
      <OldConversations notify={notify} onDeleted={all.reload} />
    </>
  );
}

function BackButton({ onClick }) {
  return (
    <button type="button" className="btn btn--ghost btn--sm" onClick={onClick}>
      <ChevronLeft size={16} aria-hidden="true" />
      All messages
    </button>
  );
}

function Thread({ id, notify, onBack, onRead }) {
  const fetcher = useCallback(async () => {
    const thread = await messagesApi.open(id);
    onRead(); // opening it marks it read, so refresh the badge
    return thread;
  }, [id, onRead]);
  const thread = useResource(fetcher, { interval: 15000 });
  const { run, busy } = useAction(notify);
  const [body, setBody] = useState("");
  if (thread.loading) return <LoadingState label="Opening…" />;
  if (!thread.data) return <ErrorState error={thread.error} onRetry={thread.reload} />;
  const t = thread.data;
  const colleagues = t.kind === "colleague";
  return (
    <div className="page">
      <BackButton onClick={onBack} />
      <PageHeader
        title={t.subject}
        description={colleagues ? undefined : `${t.starter.name} to ${t.to}`}
        actions={
          t.can_reply && (
            <ActionButton
              className="btn btn--ghost btn--sm"
              busy={busy === "archive"}
              onClick={() => run("archive", () => messagesApi.archive(id, !t.archived), { success: t.archived ? "Back in your list." : "Archived. It comes back if someone writes again.", after: onBack })}
            >
              {t.archived ? <ArchiveRestore size={16} aria-hidden="true" /> : <Archive size={16} aria-hidden="true" />}
              {t.archived ? "Move back to my messages" : "Archive"}
            </ActionButton>
          )
        }
      />
      <section className="panel" aria-label="Conversation">
        {colleagues && t.can_reply && <p className="notice">Only you, {t.subject} and the Principal can read this conversation.</p>}
        <ol className="bubbles">
          {t.messages.map((m) => (
            <li key={m.id} className={cx("bubble", m.mine && "bubble--mine")}>
              <p className="prewrap">{m.body}</p>
              <p className="muted">
                {m.mine ? "You" : m.sender}, {formatDateTime(m.created_at)}
              </p>
            </li>
          ))}
        </ol>
        {t.can_reply ? (
          <form
            className="reply"
            onSubmit={async (e) => {
              e.preventDefault();
              if (await run("reply", async () => (await messagesApi.reply(id, body.trim()), true), { after: thread.reload })) setBody("");
            }}
          >
            <textarea className="input" rows={3} maxLength={4000} value={body} onChange={(e) => setBody(e.target.value)} aria-label="Your reply" placeholder="Write a reply" />
            <ActionButton type="submit" className="btn btn--primary" busy={busy === "reply"} disabled={!body.trim()}>
              <Send size={16} aria-hidden="true" />
              Send
            </ActionButton>
            {t.can_settle && (
              <ActionButton className="btn btn--ghost" busy={busy === "settle"} onClick={() => run("settle", () => messagesApi.settle(id), { success: "Marked as not needing an answer.", after: thread.reload })}>
                No answer needed
              </ActionButton>
            )}
          </form>
        ) : (
          <p className="notice">You're viewing this conversation as Principal. {colleagues ? "They know that you can read it, but don't see that you opened it." : "The parent and teacher don't see that you opened it."}</p>
        )}
      </section>
    </div>
  );
}

// A message to the Principal with its subject chosen from a list, so there's less to fill in.
function Feedback({ notify, onBack, onSent }) {
  const [topic, setTopic] = useState(TOPICS[0]);
  const [body, setBody] = useState("");
  const { run, busy } = useAction(notify);
  const submit = async (e) => {
    e.preventDefault();
    const sent = await run("send", () => messagesApi.start({ kind: "school", subject: FEEDBACK + topic, body: body.trim() }), { success: "Thank you for your feedback." });
    if (sent) onSent(sent.id);
  };
  return (
    <div className="page">
      <BackButton onClick={onBack} />
      <PageHeader title="Give feedback" description="It goes to the Principal with your name, so they can answer you." />
      <form className="panel stack" onSubmit={submit}>
        <Field label="What is it about?">
          <select className="input" value={topic} onChange={(e) => setTopic(e.target.value)}>
            {TOPICS.map((t) => (
              <option key={t}>{t}</option>
            ))}
          </select>
        </Field>
        <Field label="Your feedback">
          <textarea className="input" rows={6} maxLength={4000} required value={body} placeholder="What works well, or what could be better?" onChange={(e) => setBody(e.target.value)} />
        </Field>
        <div>
          <ActionButton type="submit" className="btn btn--primary" busy={busy === "send"} disabled={!body.trim()}>
            <Send size={16} aria-hidden="true" />
            Send
          </ActionButton>
        </div>
      </form>
    </div>
  );
}

const option = (r) => (
  <option key={r.id} value={r.id}>
    {r.label}
    {r.classes ? ` (${r.classes})` : ""}
  </option>
);

function NewThread({ notify, onBack, onSent }) {
  const { user } = useAuth();
  const recipients = useResource(messagesApi.recipients, { interval: 0 });
  const [to, setTo] = useState(isPrincipal(user) ? "" : "school");
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const { run, busy } = useAction(notify);
  const people = recipients.data ?? [];
  const person = people.find((r) => String(r.id) === to);
  const colleague = person?.kind === "colleague";
  const colleagues = people.filter((r) => r.kind === "colleague");
  const teachers = people.filter((r) => r.kind !== "colleague");
  const submit = async (e) => {
    e.preventDefault();
    const target = to === "school" ? { kind: "school" } : { kind: person.kind, teacher_id: person.id };
    const sent = await run("send", () => messagesApi.start({ ...target, subject: colleague ? null : subject.trim(), body: body.trim() }), { success: "Message sent." });
    if (sent) onSent(sent.id);
  };
  return (
    <div className="page">
      <BackButton onClick={onBack} />
      <PageHeader title="New message" description={user.role === "family" || isPrincipal(user) ? "Write to one teacher, or ask the Principal a question about the school." : "Write to a colleague, or ask the Principal a question."} />
      <form className="panel stack" onSubmit={submit}>
        <Field label="To">
          <select className="input" value={to} required onChange={(e) => setTo(e.target.value)}>
            {isPrincipal(user) ? (
              <option value="" disabled>
                Choose a teacher
              </option>
            ) : (
              <option value="school">The Principal (school questions)</option>
            )}
            {colleagues.length > 0 && teachers.length > 0 ? <optgroup label="Your children's teachers">{teachers.map(option)}</optgroup> : teachers.map(option)}
            {colleagues.length > 0 && <optgroup label="Colleagues">{colleagues.map(option)}</optgroup>}
          </select>
        </Field>
        {colleague ? (
          <p className="muted">They get an email when you write. The Principal can read conversations between colleagues.</p>
        ) : (
          <Field label="Subject">
            <input className="input" value={subject} maxLength={120} required onChange={(e) => setSubject(e.target.value)} />
          </Field>
        )}
        <Field label="Message">
          <textarea className="input" rows={6} maxLength={4000} value={body} required onChange={(e) => setBody(e.target.value)} />
        </Field>
        <div>
          <ActionButton type="submit" className="btn btn--primary" busy={busy === "send"} disabled={!to || (!colleague && !subject.trim()) || !body.trim()}>
            <Send size={16} aria-hidden="true" />
            Send
          </ActionButton>
        </div>
      </form>
    </div>
  );
}
