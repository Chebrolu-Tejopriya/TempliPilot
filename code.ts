// This plugin will open a window to prompt the user to enter a number, and
// it will then create that many rectangles on the screen.

// This file holds the main code for plugins. Code in this file has access to
// the *figma document* via the figma global object.
// You can access browser APIs in the <script> tag inside "ui.html" which has a
// full browser environment (See https://www.figma.com/plugin-docs/how-plugins-run).

// This shows the HTML page in "ui.html".
figma.showUI(__html__);

// Calls to "parent.postMessage" from within the HTML page will trigger this
// callback. The callback will be passed the "pluginMessage" property of the
// posted message.
figma.ui.onmessage =  async (msg: any) => {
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

  if (msg.type === 'selectVariant') {
    const variantId = msg.variantId as string;
    const node = await figma.getNodeByIdAsync(variantId);
    if (node && node.type === 'COMPONENT') {
      figma.currentPage.selection = [node];
      figma.viewport.scrollAndZoomIntoView([node]);
    }
    return;
  }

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

    // Find a selected frame to treat as the template destination (climb up if needed)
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

    // 1) Rename the template frame/component/instance to the crypto name
    try {
      (targetFrame as BaseNode & { name: string }).name = cryptoName;
    } catch {}

    // 2) Replace illustration on the right: prefer a node named "Illustration"; else match same component set; else right-most instance
    const componentSet = variantNode.parent && variantNode.parent.type === 'COMPONENT_SET' ? variantNode.parent as ComponentSetNode : null;
    let placedIllustration: InstanceNode | null = null;
    // Try a node named "Illustration" first (any type)
    const illustrationNode = (targetFrame as BaseNode & ChildrenMixin).findOne ? (targetFrame as BaseNode & ChildrenMixin).findOne(n => /illustration/i.test(n.name)) as SceneNode | null : null;
    if (illustrationNode) {
      const { x, y, rotation } = illustrationNode as any;
      const width = (illustrationNode as any).width || undefined;
      const height = (illustrationNode as any).height || undefined;
      const parent = illustrationNode.parent as (BaseNode & ChildrenMixin) | null;
      const idx = parent ? parent.children.indexOf(illustrationNode) : -1;
      const newInstance = variantNode.createInstance();
      if (parent) parent.insertChild(Math.max(0, idx), newInstance); else figma.currentPage.appendChild(newInstance);
      if (typeof x === 'number') newInstance.x = x; if (typeof y === 'number') newInstance.y = y; if (typeof rotation === 'number') newInstance.rotation = rotation;
      if (width && height) { try { newInstance.resizeWithoutConstraints(width, height); } catch {} }
      illustrationNode.remove();
      placedIllustration = newInstance;
    } else if (componentSet) {
      const candidateInstances = (targetFrame as BaseNode & ChildrenMixin).findAll ? (targetFrame as BaseNode & ChildrenMixin).findAll(n => n.type === 'INSTANCE') as InstanceNode[] : [];
      const toReplace = candidateInstances.find(inst =>
        (inst.mainComponent && inst.mainComponent.parent && inst.mainComponent.parent.id === componentSet.id) ||
        (typeof inst.name === 'string' && (inst.name === componentSet.name || inst.name.includes(componentSet.name)))
      ) || null;
      if (toReplace) {
        const { x, y, rotation, constraints } = toReplace;
        const { width, height } = toReplace;
        const parent = toReplace.parent as (BaseNode & ChildrenMixin) | null;
        const newInstance = variantNode.createInstance();
        newInstance.x = x; newInstance.y = y; newInstance.rotation = rotation;
        if (parent) parent.insertChild(parent.children.indexOf(toReplace), newInstance); else figma.currentPage.appendChild(newInstance);
        try { newInstance.resizeWithoutConstraints(width, height); } catch {}
        try { (newInstance as any).constraints = constraints; } catch {}
        toReplace.remove();
        placedIllustration = newInstance;
      } else {
        // If not found, just drop the illustration near the top-right of target (local coords)
        const newInstance = variantNode.createInstance();
        if ('appendChild' in targetFrame) {
          (targetFrame as any).appendChild(newInstance);
          if ('width' in targetFrame) {
            newInstance.x = (targetFrame as any).width - newInstance.width - 16;
            newInstance.y = 16;
          }
        } else {
          figma.currentPage.appendChild(newInstance);
        }
        placedIllustration = newInstance;
      }
    }
    if (!placedIllustration) {
      // Fallback: replace the right-most instance in the template
      const instances = (targetFrame as BaseNode & ChildrenMixin).findAll ? (targetFrame as BaseNode & ChildrenMixin).findAll(n => n.type === 'INSTANCE') as InstanceNode[] : [];
      if (instances.length > 0) {
        const rightMost = instances.slice().sort((a, b) => (b.x + b.width) - (a.x + a.width))[0];
        const { x, y, rotation, constraints } = rightMost;
        const { width, height } = rightMost;
        const parent = rightMost.parent as (BaseNode & ChildrenMixin) | null;
        const newInstance = variantNode.createInstance();
        newInstance.x = x; newInstance.y = y; newInstance.rotation = rotation;
        if (parent) parent.insertChild(parent.children.indexOf(rightMost), newInstance); else figma.currentPage.appendChild(newInstance);
        try { newInstance.resizeWithoutConstraints(width, height); } catch {}
        try { (newInstance as any).constraints = constraints; } catch {}
        rightMost.remove();
        placedIllustration = newInstance;
      }
    }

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
      } catch {}
    };
    const allText = (targetFrame as BaseNode & ChildrenMixin).findAll ? (targetFrame as BaseNode & ChildrenMixin).findAll(n => n.type === 'TEXT') as TextNode[] : [];
    const visibleText = allText.filter(t => (t.visible !== false));
    // Scope to Text Fields group if it exists
    const textFieldsGroup = (targetFrame as BaseNode & ChildrenMixin).findOne ? (targetFrame as BaseNode & ChildrenMixin).findOne(n => /text\s*fields/i.test(n.name)) as (BaseNode & ChildrenMixin | null) : null;
    const scopedText = textFieldsGroup && 'findAll' in textFieldsGroup ? (textFieldsGroup as any).findAll((n: SceneNode) => n.type === 'TEXT') as TextNode[] : visibleText;
    // Prefer direct content matches first
    let prefixNode: TextNode | undefined = scopedText.find(t => t.characters.trim() === 'How to buy')
      || scopedText.find(t => t.characters.trim() === 'How to mine')
      || scopedText.find(t => t.characters.trim() === 'How to stake');
    let cryptoNode: TextNode | undefined = scopedText.find(t => /^\w+\??$/.test(t.characters.trim())) || scopedText.find(t => t.characters.trim() === 'Walrus');

    // If still not found, use layer name hints
    const byName = (rx: RegExp) => scopedText.find(t => rx.test(t.name));
    if (!prefixNode) prefixNode = byName(/prefix|heading|title/i);
    if (!cryptoNode) cryptoNode = byName(/crypto|name|coin|token/i);
    // If not found, use first by visual order
    const ordered = scopedText.slice().sort((a, b) => (a.y === b.y ? a.x - b.x : a.y - b.y));
    if (!prefixNode) prefixNode = ordered[0];
    // Crypto node: prefer by layer name, else the next by visual order not equal to prefix
    if (!cryptoNode) cryptoNode = ordered.find(t => t !== prefixNode);
    // As last resort, choose the largest non-prefix
    if (!cryptoNode) {
      const sized = await Promise.all(visibleText.map(async t => {
        let size = 0; try { const f = t.fontSize as number; size = typeof f === 'number' ? f : 0; } catch {}
        return { t, size };
      }));
      cryptoNode = sized.filter(s => s.t !== prefixNode).sort((a,b) => b.size - a.size)[0]?.t;
    }
    if (prefixNode) { await loadAllFonts(prefixNode); try { prefixNode.characters = prefixText; } catch {} }
    if (cryptoNode) { await loadAllFonts(cryptoNode); try { cryptoNode.characters = cryptoName; } catch {} }

    // Diagnostics to help verify behavior quickly
    figma.notify(`Updated: name, text=${Boolean(prefixNode && cryptoNode)} (${prefixNode?.name || 'n/a'} -> ${cryptoNode?.name || 'n/a'}), illustration=${Boolean(placedIllustration)} | textCount=${allText.length}`);

    const focusNode = (placedIllustration as SceneNode | null) || (cryptoNode as unknown as SceneNode | null) || (targetFrame as SceneNode);
    figma.currentPage.selection = [focusNode as SceneNode];
    figma.viewport.scrollAndZoomIntoView([focusNode as SceneNode]);
    figma.notify('Applied variant and updated crypto name.');
    return;
  }
};
