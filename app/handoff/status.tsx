import { useEffect, useState } from "react";
import { useRevalidator } from "react-router";

const STATUS = {
  waiting: { label: "Waiting", tone: "info" },
  sending: { label: "Sending", tone: "info" },
  sent: { label: "Sent", tone: "success" },
  retrying: { label: "Retrying", tone: "warning" },
  attention: { label: "Needs attention", tone: "critical" },
} as const;

export function StatusBadge({ status, slot }: { status: string; slot?: "accessory" }) {
  const { label, tone } = STATUS[status as keyof typeof STATUS];
  return (
    <s-badge slot={slot} tone={tone}>
      {label}
    </s-badge>
  );
}

/** A time in the reader's own time zone, which only the browser knows. */
export function Time({ at }: { at: string }) {
  const [text, setText] = useState("");
  useEffect(() => {
    setText(
      new Date(at).toLocaleString("en-US", {
        month: "short",
        day: "numeric",
        hour: "numeric",
        minute: "2-digit",
      }),
    );
  }, [at]);
  return <>{text}</>;
}

/** Keeps the page current while it's on screen. */
export function useLiveUpdates(seconds = 5) {
  const { revalidate } = useRevalidator();
  useEffect(() => {
    const timer = setInterval(() => {
      if (!document.hidden) revalidate();
    }, seconds * 1000);
    return () => clearInterval(timer);
  }, [revalidate, seconds]);
}
