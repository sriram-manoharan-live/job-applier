// Framework-style state: the model changes only when the shims see events. Validation reads the
// model, never the DOM, so writing `element.value` directly leaves a field empty (as on Workday).
(() => {
  const model = {};
  const fields = new Map(); // name -> element to mark invalid
  const clicks = [];

  window.__fixture = {
    model,
    clicks,
    // `required` fields are the ones validate() reports when their model entry is empty.
    register(name, element) {
      fields.set(name, element);
      model[name] = '';
    },
    set(name, value) {
      model[name] = value;
      fields.get(name)?.removeAttribute('aria-invalid');
    },
    // Returns the names of the empty fields and marks them aria-invalid.
    validate() {
      const invalid = [];
      for (const [name, element] of fields) {
        const value = model[name];
        const empty = value === '' || value === false || (Array.isArray(value) && value.length === 0);
        if (empty) {
          element.setAttribute('aria-invalid', 'true');
          invalid.push(name);
        } else {
          element.removeAttribute('aria-invalid');
        }
      }
      return invalid;
    },
  };
})();
