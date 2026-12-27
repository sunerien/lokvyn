import { Check, Copy, X } from "lucide-react";
import { useEffect, useState } from "react";
import { translate, type Locale } from "./i18n";

export default function CopyButton({
  value,
  label,
  locale,
}: {
  value: string;
  label: string;
  locale: Locale;
}) {
  const [feedback, setFeedback] = useState("");
  useEffect(() => {
    if (!feedback) return;
    const timer = setTimeout(() => setFeedback(""), 1800);
    return () => clearTimeout(timer);
  }, [feedback]);
  const title = translate(locale, feedback || label);
  return (
    <button
      className="icon-button"
      aria-label={title}
      title={title}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(value);
          setFeedback("Copied");
        } catch {
          setFeedback("Copy failed");
        }
      }}
    >
      {feedback === "Copied" ? (
        <Check size={15} />
      ) : feedback ? (
        <X size={15} />
      ) : (
        <Copy size={15} />
      )}
    </button>
  );
}
