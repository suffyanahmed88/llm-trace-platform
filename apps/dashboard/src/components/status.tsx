/** Says in words what its colour repeats. */
export function Status({ isError, label }: { isError: boolean; label?: string }) {
  if (!isError) return <span className="whitespace-nowrap text-muted">{label ?? 'OK'}</span>;
  return (
    <span className="font-medium whitespace-nowrap text-danger">
      <span aria-hidden="true">✕ </span>
      {label ?? 'Error'}
    </span>
  );
}
