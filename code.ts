// This plugin will open a window to prompt the user to enter a number, and
// it will then create that many rectangles on the screen.

// This file holds the main code for plugins. Code in this file has access to
// the *figma document* via the figma global object.
// You can access browser APIs in the <script> tag inside "ui.html" which has a
// full browser environment (See https://www.figma.com/plugin-docs/how-plugins-run).

// This shows the HTML page in "ui.html".
figma.showUI(__html__, { width: 520, height: 640 });

// Constants for font sizes
const DEFAULT_FONT_SIZE_PREFIX = 64;
const DEFAULT_FONT_SIZE_CRYPTO = 64;
const SMALL_FONT_SIZE = 50;

// Utility: ensure crypto string ends with '?'
const ensureQuestion = (s: string): string => (s.endsWith('?') ? s : `${s}?`);

// Helper: type guard to check for children capability
const hasChildren = (n: BaseNode): n is BaseNode & ChildrenMixin => {
  return !!(n && (n as any).findAll && (n as any).findOne);
};

// Calls to "parent.postMessage" from within the HTML page will trigger this
// callback. The callback will be passed the "pluginMessage" property of the
// posted message.
figma.ui.onmessage = async (msg: any) => {
  // ---------- LOAD SELECTED COMPONENT SET ----------
  if (msg.type === 'loadSelectedSet') {
    const selection = figma.currentPage.selection;
    const selected = selection && selection[0];

    const findComponentSetFromNode = (node: SceneNode | null): ComponentSetNode | null => {
      if (!node) return null;
      if (node.type === 'COMPONENT_SET') return node as ComponentSetNode;
      if (node.type === 'COMPONENT') return (node.parent && node.parent.type === 'COMPONENT_SET') ? (node.parent as ComponentSetNode) : null;
      if (node.type === 'INSTANCE') {
        const mc = node.mainComponent;
        if (mc && mc.parent && mc.parent.type === 'COMPONENT_SET') return mc.parent as ComponentSetNode;
      }
      return null;
    };

    const componentSet = findComponentSetFromNode(selected);
    if (!componentSet) {
      figma.notify('Select a component set, a component within it, or an instance.');
      figma.ui.postMessage({ type: 'componentVariants', variants: [], reason: 'no-component-set' });
      return;
    }

    const variants = componentSet.children
      .filter((n): n is ComponentNode => n.type === 'COMPONENT')
      .map((c: ComponentNode) => ({ id: c.id, name: c.name }));

    figma.ui.postMessage({ type: 'componentVariants', variants, reason: variants.length ? 'ok' : 'no-variants' });
    return;
  }

  // ---------- SELECT VARIANT (scroll into view) ----------
  if (msg.type === 'selectVariant') {
    const variantId = msg.variantId as string;
    const node = await figma.getNodeByIdAsync(variantId);
    if (node && node.type === 'COMPONENT') {
      figma.currentPage.selection = [node];
      figma.viewport.scrollAndZoomIntoView([node]);
    }
    return;
  }

  // ---------- APPLY A SINGLE TEMPLATE (applyTemplate) ----------
  if (msg.type === 'applyTemplate') {
    const { prefixText, cryptoName, variantId } = msg as { prefixText: string; cryptoName: string; variantId: string };
    if (!variantId) {
      figma.notify('Select a variant first.');
      return;
    }
    const variantNode = await figma.getNodeByIdAsync(variantId);
    if (!variantNode || variantNode.type !== 'COMPONENT') {
      figma.notify('Could not resolve selected variant.');
      return;
    }

    // Find the template frame/component/instance (climb if necessary)
    const selection = figma.currentPage.selection;
    const isContainer = (n: SceneNode | null) => !!n && (n.type === 'FRAME' || n.type === 'COMPONENT' || n.type === 'INSTANCE');
    const climbToContainer = (n: SceneNode | null): FrameNode | ComponentNode | InstanceNode | null => {
      let cur: SceneNode | null = n;
      while (cur && !isContainer(cur)) {
        cur = (cur.parent && cur.parent.type !== 'PAGE') ? (cur.parent as SceneNode) : null;
      }
      return (cur && isContainer(cur)) ? (cur as any) : null;
    };
    const targetFrame = climbToContainer(selection && selection[0]) as FrameNode | ComponentNode | InstanceNode | null;
    if (!targetFrame) {
      figma.notify('Select a template frame (or component/instance) to apply to.');
      return;
    }

    // Rename target to cryptoName (not including '?') for the layer name — optional
    try {
      (targetFrame as BaseNode & { name: string }).name = cryptoName;
    } catch { /* ignore */ }

    // 2) Swap illustration variant (match by component set name). Prefer node named "Illustration"
    const componentSet = variantNode.parent && variantNode.parent.type === 'COMPONENT_SET' ? variantNode.parent as ComponentSetNode : null;
    let placedIllustration: InstanceNode | null = null;

    const trySwapIn = async (scope: BaseNode & ChildrenMixin | null): Promise<InstanceNode | null> => {
      if (!scope || !componentSet) return null;
      const instances = scope.findAll((n: SceneNode) => n.type === 'INSTANCE') as InstanceNode[];
      for (const inst of instances) {
        // getMainComponentAsync safe usage
        try {
          const mc = await inst.getMainComponentAsync();
          const parent = mc && mc.parent;
          if (parent && parent.type === 'COMPONENT_SET' && (parent as ComponentSetNode).name === componentSet.name) {
            inst.swapComponent(variantNode);
            return inst;
          }
        } catch { /* ignore */ }
      }
      return null;
    };

    const illustrationContainer = hasChildren(targetFrame) && (targetFrame as BaseNode & ChildrenMixin).findOne
      ? (targetFrame as BaseNode & ChildrenMixin).findOne((n: SceneNode) => /illustration/i.test(n.name)) as (BaseNode & ChildrenMixin | null)
      : null;

    placedIllustration = (await trySwapIn(illustrationContainer)) || (await trySwapIn(targetFrame as any));

    // 3) Update text fields: prioritize Text inside a group named "Text Fields"
    const loadAllFonts = async (t: TextNode) => {
      try {
        const fontName = t.fontName as FontName | typeof figma.mixed;
        if (fontName === figma.mixed) {
          const ranges = t.getRangeAllFontNames(0, t.characters.length) as FontName[];
          for (const fn of ranges) { await figma.loadFontAsync(fn); }
        } else {
          await figma.loadFontAsync(fontName as FontName);
        }
      } catch { /* ignore font load failures */ }
    };

    const allText = hasChildren(targetFrame)
      ? (targetFrame as BaseNode & ChildrenMixin).findAll((n: SceneNode) => n.type === 'TEXT') as TextNode[]
      : [];
    const visibleText = allText.filter((t) => (t.visible !== false));
    const textFieldsGroup = hasChildren(targetFrame) && (targetFrame as BaseNode & ChildrenMixin).findOne
      ? (targetFrame as BaseNode & ChildrenMixin).findOne((n: SceneNode) => /text\s*fields/i.test(n.name)) as (BaseNode & ChildrenMixin | null)
      : null;
    const scopedText = textFieldsGroup && 'findAll' in textFieldsGroup
      ? (textFieldsGroup as any).findAll((n: SceneNode) => n.type === 'TEXT') as TextNode[]
      : visibleText;

    // Heuristics to find prefix and crypto nodes
    let prefixNode: TextNode | undefined = scopedText.find((t) => t.characters.trim() === 'How to buy')
      || scopedText.find((t) => t.characters.trim() === 'How to mine')
      || scopedText.find((t) => t.characters.trim() === 'How to stake');

    let cryptoNode: TextNode | undefined = scopedText.find((t) => /^\w+\??$/.test(t.characters.trim()))
      || scopedText.find((t) => t.characters.trim() === 'Walrus');

    const byName = (rx: RegExp) => scopedText.find((t) => rx.test(t.name));
    if (!prefixNode) prefixNode = byName(/prefix|heading|title/i);
    if (!cryptoNode) cryptoNode = byName(/crypto|name|coin|token/i);

    const ordered = scopedText.slice().sort((a, b) => (a.y === b.y ? a.x - b.x : a.y - b.y));
    if (!prefixNode) prefixNode = ordered[0];
    if (!cryptoNode) cryptoNode = ordered.find((t) => t !== prefixNode);

    if (!cryptoNode) {
      const sized = await Promise.all(visibleText.map(async (t) => {
        let size = 0;
        try { const f = t.fontSize as number; size = typeof f === 'number' ? f : 0; } catch { /* ignore */ }
        return { t, size };
      }));
      cryptoNode = sized.filter((s) => s.t !== prefixNode).sort((a, b) => b.size - a.size)[0]?.t;
    }

    // Apply text + font sizes. Ensure crypto contains '?'
    const finalCrypto = ensureQuestion(cryptoName);

    if (prefixNode) {
      await loadAllFonts(prefixNode);
      try {
        prefixNode.characters = prefixText;
        prefixNode.fontSize = finalCrypto.length > 17 ? SMALL_FONT_SIZE : DEFAULT_FONT_SIZE_PREFIX;
        prefixNode.letterSpacing = { value: 0, unit: 'PIXELS' };
      } catch { /* ignore text set failures */ }
    }

    if (cryptoNode) {
      await loadAllFonts(cryptoNode);
      try {
        cryptoNode.characters = finalCrypto;
        cryptoNode.fontSize = finalCrypto.length > 17 ? SMALL_FONT_SIZE : DEFAULT_FONT_SIZE_CRYPTO;
        cryptoNode.letterSpacing = { value: 0, unit: 'PIXELS' };
      } catch { /* ignore */ }
    }

    figma.notify('Applied variant and updated crypto name.');
    const focusNode = (placedIllustration as SceneNode | null) || (cryptoNode as unknown as SceneNode | null) || (targetFrame as SceneNode);
    figma.currentPage.selection = [focusNode as SceneNode];
    figma.viewport.scrollAndZoomIntoView([focusNode as SceneNode]);
    return;
  }

  // ---------- APPLY MULTIPLE TEMPLATES (applyTemplates) ----------
  if (msg.type === 'applyTemplates') {
    const { prefixText, cryptoNames, variantIds } = msg as { prefixText: string; cryptoNames: string[]; variantIds: string[] };
    if (!variantIds || !variantIds.length) { figma.notify('No variants selected.'); return; }

    // Determine frames order: current selection filtered to frames, components, or instances
    let containers = figma.currentPage.selection.filter((n) => n.type === 'FRAME' || n.type === 'COMPONENT' || n.type === 'INSTANCE') as (FrameNode | ComponentNode | InstanceNode)[];
    if (!containers.length) { figma.notify('Select one or more template frames.'); return; }

    // If only one template selected but multiple variants, duplicate the template
    if (containers.length === 1 && variantIds.length > 1) {
      const base = containers[0];
      const parent = (base.parent && 'appendChild' in base.parent) ? (base.parent as unknown as ChildrenMixin & BaseNode) : null;
      const gap = 40;
      const baseWidth = (base as any).width || 0;
      const baseX = (base as any).x || 0;
      const baseY = (base as any).y || 0;
      const duplicates: (FrameNode | ComponentNode | InstanceNode)[] = [];

      for (let i = 1; i < variantIds.length; i++) {
        const dup = (base as any).clone() as FrameNode | ComponentNode | InstanceNode;
        if (parent) parent.appendChild(dup);
        try { (dup as any).x = baseX + i * (baseWidth + gap); (dup as any).y = baseY; } catch { /* ignore */ }
        duplicates.push(dup);
      }
      containers = [base, ...duplicates];
      figma.currentPage.selection = containers;
    }

    // Use selection order as the intended mapping order
    const orderedTargets = containers;
    const pairs = orderedTargets.map((target, idx) => ({
      target,
      variantId: variantIds[idx % variantIds.length],
      cryptoName: (cryptoNames && cryptoNames.length ? cryptoNames[idx % cryptoNames.length] : cryptoNames && cryptoNames[0]) as string
    }));

    for (const { target, variantId, cryptoName } of pairs) {
      // small yield to allow UI to react
      figma.currentPage.selection = [target];
      await new Promise((resolve) => setTimeout(resolve, 0));

      const variantNode = await figma.getNodeByIdAsync(variantId);
      if (!variantNode || variantNode.type !== 'COMPONENT') continue;

      // Rename target
      try { (target as any).name = cryptoName; } catch { /* ignore */ }

      const componentSet = variantNode.parent && variantNode.parent.type === 'COMPONENT_SET' ? variantNode.parent as ComponentSetNode : null;

      // swap illustration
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
          } catch { /* ignore */ }
        }
        return null;
      };

      const illustrationContainer = hasChildren(target) && (target as BaseNode & ChildrenMixin).findOne
        ? (target as BaseNode & ChildrenMixin).findOne((n: SceneNode) => /illustration/i.test(n.name)) as (BaseNode & ChildrenMixin | null)
        : null;

      await trySwapIn(illustrationContainer) || await trySwapIn(target as any);

      // Text update
      const textFieldsGroup = hasChildren(target) && (target as BaseNode & ChildrenMixin).findOne
        ? (target as BaseNode & ChildrenMixin).findOne((n: SceneNode) => /text\s*fields/i.test(n.name)) as (BaseNode & ChildrenMixin | null)
        : null;

      const allText = (textFieldsGroup && 'findAll' in textFieldsGroup ? (textFieldsGroup as any) : (target as any)).findAll((n: SceneNode) => n.type === 'TEXT') as TextNode[];
      const visible = allText.filter((t) => t.visible !== false);
      const orderedText = visible.slice().sort((a, b) => (a.y === b.y ? a.x - b.x : a.y - b.y));
      const firstText = orderedText[0];
      const secondText = orderedText[1];

      const loadAllFonts = async (t: TextNode) => {
        try {
          const fontName = t.fontName as FontName | typeof figma.mixed;
          if (fontName === figma.mixed) {
            const ranges = t.getRangeAllFontNames(0, t.characters.length) as FontName[];
            for (const fn of ranges) { await figma.loadFontAsync(fn); }
          } else {
            await figma.loadFontAsync(fontName as FontName);
          }
        } catch { /* ignore */ }
      };

      const finalCrypto = ensureQuestion(cryptoName);

      if (firstText) {
        await loadAllFonts(firstText);
        try {
          firstText.characters = prefixText;
          firstText.fontSize = finalCrypto.length > 17 ? SMALL_FONT_SIZE : DEFAULT_FONT_SIZE_PREFIX;
          firstText.letterSpacing = { value: 0, unit: 'PIXELS' };
        } catch { /* ignore */ }
      }

      if (secondText) {
        await loadAllFonts(secondText);
        try {
          secondText.characters = finalCrypto;
          secondText.fontSize = finalCrypto.length > 17 ? SMALL_FONT_SIZE : DEFAULT_FONT_SIZE_CRYPTO;
          secondText.letterSpacing = { value: 0, unit: 'PIXELS' };
        } catch { /* ignore */ }
      }
    }

    figma.notify(pairs.length === 1 ? 'Applied variant to template.' : `Applied variants to ${pairs.length} templates.`);
    figma.ui.postMessage({ type: 'appliedCount', count: pairs.length });
    return;
  }

  // If you later add other message types (e.g., to reset selection or persist),
  // handle them here.
};
