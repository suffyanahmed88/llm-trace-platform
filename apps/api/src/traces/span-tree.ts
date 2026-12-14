interface Linked {
  id: string;
  parentSpanId: string | null;
}

export type TreeNode<Span> = Span & { children: TreeNode<Span>[] };

/**
 * Nests spans under their parents, keeping the input order among siblings. Every span appears
 * exactly once, whatever the client sent: one whose parent is missing (not delivered yet, or never
 * sent) becomes a root, and so does the first span of a parent cycle.
 */
export function buildSpanTree<Span extends Linked>(spans: Span[]): TreeNode<Span>[] {
  const nodes = new Map(
    spans.map((span): [string, TreeNode<Span>] => [span.id, { ...span, children: [] }]),
  );
  const parentOf = (node: TreeNode<Span>) =>
    node.parentSpanId === null ? undefined : nodes.get(node.parentSpanId);

  const roots: TreeNode<Span>[] = [];
  for (const node of nodes.values()) {
    (parentOf(node)?.children ?? roots).push(node);
  }

  // Spans in a cycle have a parent but cannot be reached from any root.
  const reached = new Set<TreeNode<Span>>();
  for (const root of roots) markReachable(root, reached);
  for (const node of nodes.values()) {
    if (reached.has(node)) continue;
    const parent = parentOf(node);
    if (parent) parent.children = parent.children.filter((child) => child !== node);
    roots.push(node);
    markReachable(node, reached);
  }
  return roots;
}

function markReachable<Span>(root: TreeNode<Span>, reached: Set<TreeNode<Span>>): void {
  const pending = [root];
  for (let node = pending.pop(); node !== undefined; node = pending.pop()) {
    reached.add(node);
    pending.push(...node.children);
  }
}
