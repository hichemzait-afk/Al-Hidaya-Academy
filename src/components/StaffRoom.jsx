// The staff room: one conversation for teachers, management and the Principal. Parents never see it.
import { useCallback, useEffect, useRef, useState } from "react";
import { CalendarClock, Pin, PinOff, Send, Trash2 } from "lucide-react";
import { staffRoomApi } from "../api/endpoints";
import { cx } from "../lib/cx";
import { formatDateTime, formatDay, periodLabel } from "../lib/domain";
import { useAction, useResource } from "../lib/hooks";
import { ActionButton, EmptyState, ErrorState, Field, LoadingState, Pill } from "./ui";

const longDay = (day) => formatDay(day, { weekday: "long", month: "long", day: "numeric" });

export default function StaffRoom({ notify, onRead }) {
  const readTo = useRef(null); // where "New" starts stays put while the page is open
  const fetcher = useCallback(async () => {
    const room = await staffRoomApi.open();
    readTo.current ??= room.read_to;
    onRead(); // opening it marks it read, so refresh the badge
    return { ...room, new_after: readTo.current };
  }, [onRead]);
  const room = useResource(fetcher, { interval: 15000 });
  const { run, busy } = useAction(notify);
  const [older, setOlder] = useState(null); // { posts, more } before the latest page
  const [asking, setAsking] = useState(false);
  const [body, setBody] = useState("");
  const endRef = useRef(null);
  const newest = room.data?.posts.at(-1)?.id;
  useEffect(() => {
    if (newest) endRef.current?.scrollIntoView({ block: "nearest" });
  }, [newest]);
  if (room.loading) return <LoadingState label="Opening the staff room…" />;
  if (!room.data) return <ErrorState error={room.error} onRetry={room.reload} />;

  const { pinned, can_pin: canPin, classes, summary, new_after: newAfter } = room.data;
  const posts = [...(older?.posts ?? []), ...room.data.posts.filter((p) => !older || p.id > (older.posts.at(-1)?.id ?? 0))];
  const firstNew = posts.find((p) => p.id > newAfter && !p.mine)?.id;
  const act = (key, fn, success) => run(key, fn, { success, after: room.reload });
  // What is changed on an older page is read again with it.
  const change = async (key, fn, success) => {
    await act(key, fn, success);
    if (older) setOlder(null);
  };
  const loadOlder = () =>
    run("older", async () => {
      const page = await staffRoomApi.open(posts[0].id);
      setOlder({ posts: [...page.posts, ...posts], more: page.more });
    });
  const tools = { busy, canPin, change };

  return (
    <section className="panel staff-room" aria-label="Staff room">
      <div className="staff-room__top">
        <p className="muted">For teachers, management and the Principal. Parents can&apos;t see it.</p>
        <label className="check-line">
          <input type="checkbox" checked={summary} disabled={busy === "summary"} onChange={(e) => act("summary", () => staffRoomApi.summary(e.target.checked), e.target.checked ? "You'll get an email in the evening when there's something new." : "No more evening emails.")} />
          Email me a daily summary
        </label>
      </div>
      {pinned.length > 0 && (
        <ul className="staff-room__pinned" aria-label="Pinned">
          {pinned.map((p) => (
            <li key={p.id}>
              <p className="staff-room__pin-label">
                <Pin size={13} aria-hidden="true" />
                Pinned by the Principal
              </p>
              <p className="prewrap">{p.substitute ? `Substitute needed: ${p.substitute.class_name}, ${longDay(p.substitute.day)}` : p.body}</p>
              {canPin && (
                <button type="button" className="btn btn--link btn--sm" disabled={Boolean(busy)} onClick={() => change(`pin-${p.id}`, () => staffRoomApi.pin(p.id, false), "Unpinned.")}>
                  Unpin
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {(older ? older.more : room.data.more) && (
        <ActionButton className="btn btn--ghost btn--sm staff-room__older" busy={busy === "older"} onClick={loadOlder}>
          Show older messages
        </ActionButton>
      )}
      {posts.length === 0 ? (
        <EmptyState size="compact" icon={Send} title="Nothing here yet">
          Say hello, ask a question, or share an idea for class.
        </EmptyState>
      ) : (
        <ol className="bubbles">
          {posts.map((p) => (
            <li key={p.id} className="bubble-pair">
              {p.id === firstNew && <p className="staff-room__new">New</p>}
              {p.substitute ? <Substitute post={p} {...tools} /> : <Post post={p} {...tools} />}
            </li>
          ))}
        </ol>
      )}
      <span ref={endRef} />
      {asking ? (
        <AskForm classes={classes} busy={busy === "ask"} onCancel={() => setAsking(false)} onSend={async (fields) => {
            const sent = await run("ask", () => staffRoomApi.askSubstitute(fields), { success: "Your colleagues have been asked, here and by email.", after: room.reload });
            if (sent) setAsking(false);
          }}
        />
      ) : (
        <form
          className="staff-room__write"
          onSubmit={async (e) => {
            e.preventDefault();
            if (await run("post", () => staffRoomApi.post(body.trim()), { after: room.reload })) setBody("");
          }}
        >
          <textarea className="input" rows={2} maxLength={4000} value={body} onChange={(e) => setBody(e.target.value)} aria-label="Message to the staff room" placeholder="Write to everyone" />
          <div className="staff-room__buttons">
            {classes.length > 0 && (
              <button type="button" className="btn btn--ghost" onClick={() => setAsking(true)}>
                I need a substitute
              </button>
            )}
            <ActionButton type="submit" className="btn btn--primary" busy={busy === "post"} disabled={!body.trim()}>
              <Send size={16} aria-hidden="true" />
              Send
            </ActionButton>
          </div>
        </form>
      )}
    </section>
  );
}

function Tools({ post: p, busy, canPin, change }) {
  const [sure, setSure] = useState(false);
  if (!canPin && !p.can_remove) return null;
  const covered = p.substitute?.covered_by && !p.substitute.past && !p.substitute.covering;
  return (
    <span className="staff-room__tools">
      {sure ? (
        <>
          <span>{covered ? `${p.substitute.covered_by} will be told.` : "Delete it for everyone?"}</span>
          <button type="button" className="btn btn--link btn--sm" disabled={Boolean(busy)} onClick={() => change(`remove-${p.id}`, () => staffRoomApi.remove(p.id), "Deleted.")}>
            Yes, delete
          </button>
          <button type="button" className="btn btn--link btn--sm" onClick={() => setSure(false)}>
            Keep it
          </button>
        </>
      ) : (
        <>
          {canPin && (
            <button type="button" className="icon-btn" title={p.pinned ? "Unpin" : "Pin to the top"} aria-label={p.pinned ? "Unpin" : "Pin to the top"} disabled={Boolean(busy)} onClick={() => change(`pin-${p.id}`, () => staffRoomApi.pin(p.id, !p.pinned), p.pinned ? "Unpinned." : "Pinned to the top.")}>
              {p.pinned ? <PinOff size={15} /> : <Pin size={15} />}
            </button>
          )}
          {p.can_remove && (
            <button type="button" className="icon-btn" title="Delete" aria-label="Delete this message" onClick={() => setSure(true)}>
              <Trash2 size={15} />
            </button>
          )}
        </>
      )}
    </span>
  );
}

function Post({ post: p, ...tools }) {
  return (
    <div className={cx("bubble", p.mine && "bubble--mine")}>
      <p className="staff-room__who">
        <strong>{p.mine ? "You" : p.author}</strong>, {formatDateTime(p.created_at)}
      </p>
      <p className="prewrap">{p.body}</p>
      <Tools post={p} {...tools} />
    </div>
  );
}

function Substitute({ post: p, ...tools }) {
  const s = p.substitute;
  const { busy, change } = tools;
  const cover = (on) => change(`cover-${p.id}`, () => staffRoomApi.cover(p.id, on), on ? `Thank you! ${p.author} has been told.` : "Taken back. The request is open again.");
  return (
    <div className={cx("bubble", "staff-room__sub", p.mine && "staff-room__sub--mine")}>
      <p className="staff-room__who">
        <strong>{p.mine ? "You" : p.author}</strong> {p.mine ? "need" : "needs"} a substitute, {formatDateTime(p.created_at)}
      </p>
      <p className="staff-room__class">
        <CalendarClock size={18} aria-hidden="true" />
        <span>
          {longDay(s.day)}
          <br />
          {s.class_name}
        </span>
      </p>
      {p.body && <p className="prewrap">{p.body}</p>}
      <div className="staff-room__answer">
        {s.can_cover && (
          <ActionButton className="btn btn--primary" busy={busy === `cover-${p.id}`} onClick={() => cover(true)}>
            I can cover
          </ActionButton>
        )}
        {s.covered_by && <Pill tone="success">{s.covering ? "You're covering this class" : `${s.covered_by} is covering`}</Pill>}
        {!s.covered_by && p.mine && !s.past && <Pill tone="warning">Waiting for a colleague</Pill>}
        {!s.covered_by && s.past && <Pill>This day has passed</Pill>}
        {s.can_undo && (
          <button type="button" className="btn btn--link btn--sm" disabled={Boolean(busy)} onClick={() => cover(false)}>
            {s.covering ? "I can't after all" : "Open it again"}
          </button>
        )}
      </div>
      <Tools post={p} {...tools} />
    </div>
  );
}

function AskForm({ classes, busy, onSend, onCancel }) {
  const [classId, setClassId] = useState(classes.length === 1 ? String(classes[0].id) : "");
  const [day, setDay] = useState("");
  const [note, setNote] = useState("");
  return (
    <form
      className="staff-room__ask stack"
      onSubmit={(e) => {
        e.preventDefault();
        onSend({ class_id: Number(classId), day, body: note.trim() });
      }}
    >
      <h2 className="panel__title">I need a substitute</h2>
      <Field label="Class">
        <select className="input" value={classId} required onChange={(e) => setClassId(e.target.value)}>
          <option value="" disabled>
            Choose a class
          </option>
          {classes.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}, {periodLabel(c.period)}
            </option>
          ))}
        </select>
      </Field>
      <Field label="Day">
        <input className="input" type="date" required value={day} onChange={(e) => setDay(e.target.value)} />
      </Field>
      <Field label="Note" optional hint="What should they know? Everyone on the staff can read it.">
        <textarea className="input" rows={2} maxLength={1000} value={note} placeholder="The lesson plan is ready." onChange={(e) => setNote(e.target.value)} />
      </Field>
      <div className="staff-room__buttons">
        <button type="button" className="btn btn--ghost" onClick={onCancel}>
          Cancel
        </button>
        <ActionButton type="submit" className="btn btn--primary" busy={busy} disabled={!classId || !day}>
          Ask my colleagues
        </ActionButton>
      </div>
    </form>
  );
}
