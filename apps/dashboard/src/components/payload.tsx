import { formatInteger } from '@/lib/format';

const MAX_CHARACTERS = 20_000;

/** Shows untrusted JSON as text. Payloads can be close to 1 MiB, so long ones are cut. */
export function Payload({ title, value }: { title: string; value: unknown }) {
  return (
    <section aria-label={title} className="space-y-1">
      <p className="text-muted">{title}</p>
      {value == null ? <p>Not recorded</p> : <PayloadText title={title} value={value} />}
    </section>
  );
}

function PayloadText({ title, value }: { title: string; value: unknown }) {
  const text = typeof value === 'string' ? value : JSON.stringify(value, null, 2);
  return (
    <>
      <pre
        tabIndex={0}
        role="region"
        aria-label={`${title} content`}
        className="max-h-80 overflow-auto rounded-md border border-line bg-page p-3 text-xs break-words whitespace-pre-wrap"
      >
        {text.slice(0, MAX_CHARACTERS)}
      </pre>
      {text.length > MAX_CHARACTERS && (
        <p className="text-muted">
          Showing the first {formatInteger(MAX_CHARACTERS)} of {formatInteger(text.length)}{' '}
          characters.
        </p>
      )}
    </>
  );
}
