import { describe, expect, it } from 'vitest';
import { buildSpanTree, type TreeNode } from './span-tree.js';

interface Span {
  id: string;
  parentSpanId: string | null;
}

const tree = (links: [id: string, parent: string | null][]) =>
  buildSpanTree(links.map(([id, parentSpanId]) => ({ id, parentSpanId })));

/** Renders a tree as "root(child child(grandchild))". */
const render = (nodes: TreeNode<Span>[]): string =>
  nodes.map((n) => (n.children.length > 0 ? `${n.id}(${render(n.children)})` : n.id)).join(' ');

describe('buildSpanTree', () => {
  it('nests children, even when they come before their parent', () => {
    const nodes = tree([
      ['leaf', 'mid'],
      ['mid', 'root'],
      ['root', null],
      ['mid2', 'root'],
    ]);
    expect(render(nodes)).toBe('root(mid(leaf) mid2)');
  });

  it('shows a span with a missing parent at the top level', () => {
    expect(
      render(
        tree([
          ['root', null],
          ['orphan', 'missing'],
        ]),
      ),
    ).toBe('root orphan');
  });

  it('breaks cycles without losing spans', () => {
    const nodes = tree([
      ['root', null],
      ['a', 'c'],
      ['b', 'a'],
      ['c', 'b'],
      ['below', 'c'],
    ]);
    expect(render(nodes)).toBe('root a(b(c(below)))');
  });

  it('handles the deepest chain the API returns', () => {
    const links = Array.from({ length: 1000 }, (_, i): [string, string | null] => [
      `s${i}`,
      i === 0 ? null : `s${i - 1}`,
    ]);
    const nodes = tree(links);
    expect(nodes).toHaveLength(1);
    expect(() => JSON.stringify(nodes)).not.toThrow();
  });
});
