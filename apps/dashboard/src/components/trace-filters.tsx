import Form from 'next/form';
import Link from 'next/link';
import { RANGES } from '@/lib/time-range';

export const FILTER_NAMES = [
  'range',
  'status',
  'model',
  'environment',
  'userId',
  'sessionId',
] as const;

export type TraceFilterValues = Partial<Record<(typeof FILTER_NAMES)[number], string>>;

const TEXT_FILTERS = [
  { name: 'model', label: 'Model' },
  { name: 'environment', label: 'Environment' },
  { name: 'userId', label: 'User ID' },
  { name: 'sessionId', label: 'Session ID' },
] as const;

/** A plain GET form: filters live in the URL and work without JavaScript. */
export function TraceFilters({ values }: { values: TraceFilterValues }) {
  return (
    <Form
      action="/traces"
      // Remounts the fields when the filters change through a link instead of this form.
      key={JSON.stringify(values)}
      className="card grid grid-cols-2 items-end gap-3 p-4 md:grid-cols-4"
    >
      <label className="space-y-1">
        <span className="text-muted">Started</span>
        <select name="range" defaultValue={values.range ?? ''} className="field">
          <option value="">Any time</option>
          {Object.entries(RANGES).map(([key, { label }]) => (
            <option key={key} value={key}>
              {label}
            </option>
          ))}
        </select>
      </label>
      <label className="space-y-1">
        <span className="text-muted">Status</span>
        <select name="status" defaultValue={values.status ?? ''} className="field">
          <option value="">Any</option>
          <option value="ok">OK</option>
          <option value="error">Has errors</option>
        </select>
      </label>
      {TEXT_FILTERS.map(({ name, label }) => (
        <label key={name} className="space-y-1">
          <span className="text-muted">{label}</span>
          <input name={name} defaultValue={values[name] ?? ''} maxLength={200} className="field" />
        </label>
      ))}
      <div className="col-span-2 flex gap-2">
        <button type="submit" className="button grow">
          Apply filters
        </button>
        <Link href="/traces" prefetch={false} className="button grow">
          Clear
        </Link>
      </div>
    </Form>
  );
}
