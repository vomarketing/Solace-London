(() => {
  const init = (root) => {
    const form = root.querySelector('[data-collection-filter-app-form]');
    const count = root.querySelector('[data-collection-filter-app-result-count]');
    const submit = root.querySelector('[data-collection-filter-app-submit]');
    const clear = root.querySelector('[data-collection-filter-clear]');
    if (!form || !count || !submit) return;

    const lifecycle = new AbortController();
    const listen = (element, type, callback) => element.addEventListener(type, callback, { signal: lifecycle.signal });
    const isSearch = !!form.querySelector('input[name="q"]');
    let request;
    let drawerObserver;
    root.cleanup = () => {
      lifecycle.abort();
      request?.abort();
      drawerObserver?.disconnect();
    };

    if (isSearch) {
      form.dataset.defaultSort = 'created-descending';
      const sort = new URL(window.location.href).searchParams.get('sort_by') || 'created-descending';
      form.querySelectorAll('[name="sort_by"]').forEach((input) => { input.checked = input.value === sort; });
    }

    const groups = Array.from(root.querySelectorAll('.collection-filter-v2__group'));
    const initialInputState = Array.from(form.querySelectorAll('input')).map((input) => ({ input, checked: input.checked }));
    const initialGroupState = groups.map((group) => group.open);
    let initialResultCount = count.textContent;
    const filtersUnchanged = () => initialInputState.every(({ input, checked }) => input.type === 'radio' || input.checked === checked);

    listen(form, 'search:visible-count', (event) => {
      initialResultCount = String(event.detail.count);
      if (!request && filtersUnchanged()) count.textContent = initialResultCount;
    });

    groups.forEach((group) => {
      listen(group, 'toggle', () => {
        if (!group.open) return;
        groups.forEach((other) => { if (other !== group) other.open = false; });
      });
    });

    const updateSelectionState = () => {
      const hasSelectedFilter = !!form.querySelector('input[type="checkbox"]:checked');
      const selectedSort = form.querySelector('input[type="radio"][name="sort_by"]:checked');
      const hasSelectedSort = !!selectedSort && selectedSort.value !== form.dataset.defaultSort;
      groups.forEach((group) => {
        const selected = group.classList.contains('collection-filter-v2__group--sort')
          ? hasSelectedSort : !!group.querySelector('input[type="checkbox"]:checked');
        group.classList.toggle('has-selection', selected);
      });
      if (clear) clear.hidden = !hasSelectedFilter && !hasSelectedSort;
    };
    updateSelectionState();

    listen(form, 'search:applied-sort', (event) => {
      initialInputState.forEach((state) => {
        if (state.input.name !== 'sort_by') return;
        state.checked = state.input.value === event.detail.sort;
        state.input.checked = state.checked;
      });
      updateSelectionState();
    });

    const restoreAppliedState = () => {
      request?.abort();
      request = null;
      initialInputState.forEach(({ input, checked }) => { input.checked = checked; });
      groups.forEach((group, index) => { group.open = initialGroupState[index]; });
      count.textContent = initialResultCount;
      submit.removeAttribute('aria-busy');
      updateSelectionState();
    };

    const drawer = root.closest('[data-module-drawers-drawer]');
    if (drawer && 'MutationObserver' in window) {
      drawerObserver = new MutationObserver(() => {
        if (!drawer.classList.contains('drw-Drawer-active')) restoreAppliedState();
      });
      drawerObserver.observe(drawer, { attributes: true, attributeFilter: ['class'] });
    }

    const selectedUrl = () => {
      const url = new URL(form.action, window.location.origin);
      for (const [name, value] of new FormData(form)) {
        if (value !== '') url.searchParams.append(name, value);
      }
      return url;
    };

    listen(form, 'submit', (event) => {
      event.preventDefault();
      window.location.assign(selectedUrl().href);
    });

    if (clear) listen(clear, 'click', () => {
      form.querySelectorAll('input[type="checkbox"]:checked').forEach((input) => { input.checked = false; });
      form.querySelectorAll('input[type="radio"][name="sort_by"]').forEach((input) => { input.checked = input.value === form.dataset.defaultSort; });
      form.dispatchEvent(new Event('change', { bubbles: true }));
    });

    listen(form, 'change', async () => {
      updateSelectionState();
      request?.abort();
      request = null;
      // Sorting does not change the matching products. Reuse the applied count.
      if (isSearch && filtersUnchanged()) {
        count.textContent = initialResultCount;
        submit.removeAttribute('aria-busy');
        return;
      }
      const controller = new AbortController();
      request = controller;
      submit.setAttribute('aria-busy', 'true');
      count.textContent = '…';
      try {
        const url = selectedUrl();
        let nextCount;
        if (isSearch) {
          const query = form.querySelector('input[name="q"]').value;
          nextCount = String(await window.SolaceSearch.resolveCount(url, query, controller.signal));
        } else {
          url.searchParams.set('section_id', form.dataset.sectionId);
          const response = await fetch(url, { signal: controller.signal });
          if (!response.ok) throw new Error(`Section request failed: ${response.status}`);
          const doc = new DOMParser().parseFromString(await response.text(), 'text/html');
          nextCount = doc.querySelector('[data-collection-filter-app-result-count]')?.textContent || '—';
        }
        if (!controller.signal.aborted && request === controller) count.textContent = nextCount;
      } catch (error) {
        if (!controller.signal.aborted && request === controller) count.textContent = '—';
      } finally {
        if (request === controller) {
          request = null;
          submit.removeAttribute('aria-busy');
        }
      }
    });
  };

  class CollectionFilterApp extends HTMLElement {
    connectedCallback() {
      this.cleanup?.();
      init(this);
    }
    disconnectedCallback() {
      this.cleanup?.();
      this.cleanup = null;
    }
  }
  if (!customElements.get('collection-filter-app')) customElements.define('collection-filter-app', CollectionFilterApp);
})();
