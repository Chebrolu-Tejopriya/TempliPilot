figma.showUI(__html__, { width: 520, height: 640 });

// Constants
const DEFAULT_FONT_SIZE_PREFIX = 64;
const DEFAULT_FONT_SIZE_CRYPTO = 64;
const SMALL_FONT_SIZE = 50;

const ensureQuestion = (s: string): string => (s.endsWith('?') ? s : `${s}?`);

const hasChildren = (n: BaseNode): n is BaseNode & ChildrenMixin => !!(n && (n as any).findAll && (n as any).findOne);

figma.ui.onmessage = async (msg: any) => {
  // ---------------- LOAD COMPONENT SET ----------------
  if (msg.type === 'loadSelectedSet') {
    const selection = figma.currentPage.selection;
    const selected = selection && selection[0];

    const findComponentSetFromNode = (node: SceneNode | null): ComponentSetNode | null => {
      if (!node) return null;
      if (node.type === 'COMPONENT_SET') return node as ComponentSetNode;
      if (node.type === 'COMPONENT') return node.parent && node.parent.type === 'COMPONENT_SET' ? node.parent as ComponentSetNode : null;
      if (node.type === 'INSTANCE') {
        const mc = node.mainComponent;
        if (mc && mc.parent && mc.parent.type === 'COMPONENT_SET') return mc.parent as ComponentSetNode;
      }
      return null;
    };

    const componentSet = findComponentSetFromNode(selected);
    if (!componentSet) {
      figma.notify('Select a component set, a component, or an instance.');
      figma.ui.postMessage({ type: 'componentVariants', variants: [], reason: 'no-component-set' });
      return;
    }

    const variants = componentSet.children
      .filter((n): n is ComponentNode => n.type === 'COMPONENT')
      .map(c => ({ id: c.id, name: c.name }));

    figma.ui.postMessage({ type: 'componentVariants', variants, reason: variants.length ? 'ok' : 'no-variants' });
    return;
  }

  // ---------------- APPLY TEMPLATES ----------------
  if (msg.type === 'applyTemplates') {
    let { prefixText, cryptoNames, variantIds, customPrefix }: { prefixText: string; cryptoNames: string[]; variantIds: string[]; customPrefix?: string } = msg;

    // If prefixText is "Others", replace it with customPrefix from the input
    if (prefixText === 'Others' && customPrefix && customPrefix.trim()) {
      prefixText = customPrefix.trim();
    }

    if (!variantIds || !variantIds.length) { figma.notify('No variants selected.'); return; }

    let containers = figma.currentPage.selection.filter(n => n.type === 'FRAME' || n.type === 'COMPONENT' || n.type === 'INSTANCE') as (FrameNode | ComponentNode | InstanceNode)[];
    if (!containers.length) { figma.notify('Select one or more template frames.'); return; }

    // Duplicate templates if one frame but multiple variants
    if (containers.length === 1 && variantIds.length > 1) {
      const base = containers[0];
      const parent = (base.parent && 'appendChild' in base.parent) ? base.parent as ChildrenMixin & BaseNode : null;
      const gap = 40;
      const baseWidth = (base as any).width || 0;
      const baseX = (base as any).x || 0;
      const baseY = (base as any).y || 0;
      const duplicates: (FrameNode | ComponentNode | InstanceNode)[] = [];

      for (let i = 1; i < variantIds.length; i++) {
        const dup = (base as any).clone() as FrameNode | ComponentNode | InstanceNode;
        if (parent) parent.appendChild(dup);
        try { (dup as any).x = baseX + i * (baseWidth + gap); (dup as any).y = baseY; } catch { }
        duplicates.push(dup);
      }
      containers = [base, ...duplicates];
      figma.currentPage.selection = containers;
    }

    const orderedTargets = containers;
    const pairs = orderedTargets.map((target, idx) => ({
      target,
      variantId: variantIds[idx % variantIds.length],
      cryptoName: cryptoNames && cryptoNames.length ? cryptoNames[idx % cryptoNames.length] : cryptoNames[0]
    }));

    for (const { target, variantId, cryptoName } of pairs) {
      figma.currentPage.selection = [target];
      await new Promise(resolve => setTimeout(resolve, 0));

      const variantNode = await figma.getNodeByIdAsync(variantId);
      if (!variantNode || variantNode.type !== 'COMPONENT') continue;

      // Rename target
      try { (target as any).name = cryptoName; } catch { }

      const componentSet = variantNode.parent && variantNode.parent.type === 'COMPONENT_SET' ? variantNode.parent as ComponentSetNode : null;

      const trySwapIn = async (scope: BaseNode & ChildrenMixin | null): Promise<InstanceNode | null> => {
        if (!scope || !componentSet) return null;
        const instances = scope.findAll((n: SceneNode) => n.type === 'INSTANCE') as InstanceNode[];
        for (const inst of instances) {
          try {
            const mc = await inst.getMainComponentAsync();
            const parent = mc && mc.parent;
            if (parent && parent.type === 'COMPONENT_SET' && (parent as ComponentSetNode).name === componentSet.name) {
              inst.swapComponent(variantNode);
              return inst;
            }
          } catch { }
        }
        return null;
      };

      const illustrationContainer = hasChildren(target) && (target as BaseNode & ChildrenMixin).findOne
        ? (target as BaseNode & ChildrenMixin).findOne((n: SceneNode) => /illustration/i.test(n.name)) as BaseNode & ChildrenMixin
        : null;

      await trySwapIn(illustrationContainer) || await trySwapIn(target as any);

      // Update text nodes
      const textFieldsGroup = hasChildren(target) && (target as BaseNode & ChildrenMixin).findOne
        ? (target as BaseNode & ChildrenMixin).findOne((n: SceneNode) => /text\s*fields/i.test(n.name)) as BaseNode & ChildrenMixin
        : null;

      const allText = (textFieldsGroup && 'findAll' in textFieldsGroup ? (textFieldsGroup as any) : (target as any))
        .findAll((n: SceneNode) => n.type === 'TEXT') as TextNode[];
      const visible = allText.filter(t => t.visible !== false);
      const orderedText = visible.slice().sort((a, b) => (a.y === b.y ? a.x - b.x : a.y - b.y));
      const firstText = orderedText[0];
      const secondText = orderedText[1];

      const loadAllFonts = async (t: TextNode) => {
        try {
          const fontName = t.fontName as FontName | typeof figma.mixed;
          if (fontName === figma.mixed) {
            const ranges = t.getRangeAllFontNames(0, t.characters.length) as FontName[];
            for (const fn of ranges) await figma.loadFontAsync(fn);
          } else await figma.loadFontAsync(fontName as FontName);
        } catch { }
      };

      const finalCrypto = ensureQuestion(cryptoName);

      if (firstText) {
        await loadAllFonts(firstText);
        try {
          firstText.characters = prefixText;
          firstText.fontSize = finalCrypto.length > 17 ? SMALL_FONT_SIZE : DEFAULT_FONT_SIZE_PREFIX;
          firstText.letterSpacing = { value: 0, unit: 'PIXELS' };
        } catch { }
      }

      if (secondText) {
        await loadAllFonts(secondText);
        try {
          secondText.characters = finalCrypto;
          secondText.fontSize = finalCrypto.length > 17 ? SMALL_FONT_SIZE : DEFAULT_FONT_SIZE_CRYPTO;
          secondText.letterSpacing = { value: 0, unit: 'PIXELS' };
        } catch { }
      }
    }

    figma.notify(pairs.length === 1 ? 'Applied variant to template.' : `Applied variants to ${pairs.length} templates.`);
    figma.ui.postMessage({ type: 'appliedCount', count: pairs.length });
    return;
  }
};
