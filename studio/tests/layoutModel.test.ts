import { describe, expect, it } from 'vitest';
import {
  collectWidgets,
  createWidgetLeaf,
  dockWidgetInTree,
  minimizeWidgetInWorkspace,
  removeWidgetFromNode,
  resizeSplitInNode,
  restoreMinimizedWidget,
  toggleInternalMaximize
} from '../src/renderer/workspace/layoutModel';
import { buildAllInOneLayout } from '../src/renderer/workspace/defaultPresets';
import type { SplitNode } from '../src/shared/workspaceTypes';

describe('Dynamic Workspace Layout Engine', () => {
  it('docks widgets into splits and tab groups, then reflows proportionally on removal', () => {
    const w1 = createWidgetLeaf('timeline', { id: 'w1' });
    const w2 = createWidgetLeaf('mixer', { id: 'w2' });
    const w3 = createWidgetLeaf('record', { id: 'w3' });

    let tree = dockWidgetInTree(null, w1, null, 'edge-left');
    tree = dockWidgetInTree(tree, w2, 'w1', 'right');
    expect(tree.kind).toBe('split');
    expect(collectWidgets(tree).map((w) => w.id)).toEqual(['w1', 'w2']);

    // Dock w3 into w2 as a tab group
    tree = dockWidgetInTree(tree, w3, 'w2', 'center');
    const split = tree as SplitNode;
    expect(split.children[1].kind).toBe('tabs');
    expect(collectWidgets(tree).map((w) => w.id)).toEqual(['w1', 'w2', 'w3']);

    // Remove w2 -> TabGroup collapses cleanly back to single leaf w3
    const afterRemoveW2 = removeWidgetFromNode(tree, 'w2');
    expect(afterRemoveW2.removed?.id).toBe('w2');
    expect((afterRemoveW2.root as SplitNode).children[1].kind).toBe('widget');

    // Remove w3 -> Split collapses back to single leaf w1 (no dead regions!)
    const afterRemoveW3 = removeWidgetFromNode(afterRemoveW2.root, 'w3');
    expect(afterRemoveW3.root?.kind).toBe('widget');
    expect(afterRemoveW3.root?.id).toBe('w1');
  });

  it('enforces minimum split fractions during resize', () => {
    const w1 = createWidgetLeaf('timeline', { id: 'w1' });
    const w2 = createWidgetLeaf('mixer', { id: 'w2' });
    let tree = dockWidgetInTree(null, w1, null, 'edge-left');
    tree = dockWidgetInTree(tree, w2, 'w1', 'right');

    const split = tree as SplitNode;
    const resized = resizeSplitInNode(tree, split.id, 0, -0.49, 0.15) as SplitNode;
    expect(resized.sizes[0]).toBeGreaterThanOrEqual(0.149);
    expect(resized.sizes[1]).toBeLessThanOrEqual(0.851);
    expect(resized.sizes[0] + resized.sizes[1]).toBeCloseTo(1.0, 5);
  });

  it('preserves exact tree across internal maximize and restore', () => {
    const initial = buildAllInOneLayout();
    const originalWidgets = collectWidgets(initial.mainRoot).map((w) => w.id);

    const maxed = toggleInternalMaximize(initial, 'w_timeline');
    expect(maxed.maximized?.widgetId).toBe('w_timeline');
    expect(maxed.mainRoot?.kind).toBe('widget');
    expect(maxed.mainRoot?.id).toBe('w_timeline');

    const restored = toggleInternalMaximize(maxed, 'w_timeline');
    expect(restored.maximized).toBeNull();
    expect(collectWidgets(restored.mainRoot).map((w) => w.id)).toEqual(originalWidgets);
  });

  it('minimizes to shelf and restores back into workspace without losing widget identity', () => {
    const initial = buildAllInOneLayout();
    const minimized = minimizeWidgetInWorkspace(initial, 'w_mixer');
    expect(minimized.minimized.some((m) => m.widget.id === 'w_mixer')).toBe(true);
    expect(collectWidgets(minimized.mainRoot).some((w) => w.id === 'w_mixer')).toBe(false);

    const restored = restoreMinimizedWidget(minimized, 'w_mixer');
    expect(restored.minimized.length).toBe(0);
    expect(collectWidgets(restored.mainRoot).some((w) => w.id === 'w_mixer')).toBe(true);
  });
});
