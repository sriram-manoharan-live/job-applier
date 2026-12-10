// Framework-style state: the model changes only when the shims see events. Validation reads the
// model, never the DOM, so writing `element.value` directly leaves a field empty (as on Workday).
(() => {
  const model = {};
  const fields = new Map(); // name -> element to mark invalid
  const clicks = [];
  const isEmpty = (value) => value === '' || value === false || (Array.isArray(value) && value.length === 0);

  window.__fixture = {
    model,
    clicks,
    // validate() reports every registered field whose model entry is empty.
    register(name, element, initial = '') {
      fields.set(name, element);
      model[name] = initial;
    },
    set(name, value) {
      model[name] = value;
      // A value arriving clears the error mark; becoming empty again does not clear it.
      if (!isEmpty(value)) fields.get(name)?.removeAttribute('aria-invalid');
    },
    // Returns the names of the empty fields and marks them aria-invalid.
    validate() {
      const invalid = [];
      for (const [name, element] of fields) {
        if (isEmpty(model[name])) {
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
