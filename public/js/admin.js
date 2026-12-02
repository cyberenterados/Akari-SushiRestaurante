const $ = id => document.getElementById(id);
const money = new Intl.NumberFormat('es-AR', { style: 'currency', currency: 'ARS', maximumFractionDigits: 0 });
const collections = ['products', 'promotions'];
const status = $('status');

const controls = form =>
  Object.fromEntries(
    [...form.elements]
      .filter(input => input.name)
      .map(input => [
        input.name,
        input.type === 'checkbox'
          ? input.checked
          : input.type === 'number'
            ? input.valueAsNumber
            : input.value
      ])
  );

function setStatus(message = '', type = 'info') {
  status.textContent = message;
  status.dataset.type = message ? type : '';
}

async function api(path, method = 'GET', data = {}, contentType = 'application/json') {
  const options =
    method === 'GET'
      ? {}
      : {
          method,
          headers: { 'Content-Type': contentType, 'X-Akari-Request': '1' },
          body: contentType === 'application/json' ? JSON.stringify(data) : data
        };
  const response = await fetch(`/api/${path}`, options);
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    if (response.status === 401) showLogin();
    throw new Error(body.error || 'Ocurrió un error inesperado.');
  }
  return body;
}

function showLogin() {
  $('login').hidden = false;
  $('panel').hidden = true;
  $('logout').hidden = true;
}

function createElement(tag, text, className) {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function button(label, action, className = 'outline') {
  const node = createElement('button', label, className);
  node.type = 'button';
  node.addEventListener('click', action);
  return node;
}

function fill(form, data) {
  for (const [field, value] of Object.entries(data)) {
    const input = form.elements.namedItem(field);
    if (!input) continue;
    if (input.type === 'checkbox') input.checked = Boolean(value);
    else input.value = value ?? '';
  }
}

function setEditingBanner(collection, label) {
  const pill = $(`${collection}-editing`);
  const submitButton = $(`${collection}-submit`);
  if (label) {
    pill.textContent = `Editando: ${label}`;
    pill.hidden = false;
    submitButton.textContent = collection === 'products' ? 'Actualizar plato' : 'Actualizar promoción';
  } else {
    pill.textContent = '';
    pill.hidden = true;
    submitButton.textContent = collection === 'products' ? 'Guardar plato' : 'Guardar promoción';
  }
}

function bindUpload(form, endpoint, contentType, limitMb, feedback, onSaved) {
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const file = form.elements.file.files[0];
    const submitBtn = form.querySelector('button[type="submit"], button:not([type])');
    if (!file || submitBtn.disabled) return;
    if (file.size > limitMb * 1024 * 1024) {
      feedback.textContent = `El archivo supera el límite de ${limitMb} MB.`;
      return;
    }
    submitBtn.disabled = true;
    feedback.textContent = 'Subiendo archivo…';
    try {
      await api(endpoint, 'PUT', file, contentType);
      form.reset();
      await onSaved();
    } catch (error) {
      feedback.textContent = error.message;
    } finally {
      submitBtn.disabled = false;
    }
  });
}

function showCarta(href) {
  const current = $('carta-current');
  const preview = $('carta-preview');
  const del = $('carta-delete');
  current.hidden = !href;
  preview.hidden = !href;
  del.hidden = !href;
  if (href) {
    current.href = href;
    preview.href = `${href}?inline=1`;
  } else {
    current.removeAttribute('href');
    preview.removeAttribute('href');
  }
  $('carta-state').textContent = href
    ? 'Hay una carta en PDF publicada actualmente.'
    : 'Todavía no hay una carta publicada.';
}

function renderSummary(data) {
  const visibleProducts = data.products.filter(item => item.visible).length;
  const availableProducts = data.products.filter(item => item.visible && item.available).length;
  const activePromos = data.promotions.filter(item => item.active).length;

  const cards = [
    { label: 'Platos visibles', value: `${visibleProducts} / ${data.products.length}`, detail: `${availableProducts} disponibles` },
    { label: 'Promociones activas', value: `${activePromos} / ${data.promotions.length}`, detail: activePromos ? 'Visibles en portada' : 'Sin promociones activas' },
    { label: 'Carta PDF', value: data.media.carta ? 'Publicada' : 'Pendiente', detail: data.media.carta ? 'Descargable en web' : 'Subí un PDF abajo' },
    { label: 'WhatsApp', value: data.settings.whatsapp ? 'Activo' : 'Sin configurar', detail: data.settings.whatsapp ? `+${data.settings.whatsapp}` : 'Configuralo en contacto' }
  ];

  $('admin-summary').replaceChildren(
    ...cards.map(card => {
      const box = createElement('article', '', 'stat-card');
      box.append(
        createElement('span', card.label, 'stat-label'),
        createElement('strong', card.value, 'stat-value'),
        createElement('small', card.detail, 'stat-detail')
      );
      return box;
    })
  );
}

function promoUpload(item) {
  const wrapper = createElement('div', '', 'promo-media-box');
  if (item.hasImage) {
    const preview = createElement('img', '', 'promo-thumb');
    preview.src = `/promos/${item.id}.jpg?v=${Date.now()}`;
    preview.alt = `Vista previa de ${item.title}`;
    preview.loading = 'lazy';
    wrapper.append(preview);
  }

  const form = document.createElement('form');
  form.className = 'admin-form promo-upload';
  const label = document.createElement('label');
  const caption = document.createElement('span');
  caption.textContent = `Imagen de «${item.title}» (.jpg, hasta 5 MB)`;
  const input = document.createElement('input');
  input.type = 'file';
  input.name = 'file';
  input.required = true;
  input.accept = '.jpg,.jpeg,image/jpeg';
  label.append(caption, input);

  const actions = createElement('div', '', 'admin-actions');
  const submitBtn = createElement('button', item.hasImage ? 'Reemplazar JPG' : 'Cargar JPG', 'outline');
  actions.append(submitBtn);

  if (item.hasImage) {
    actions.append(
      button(
        'Quitar JPG',
        () => {
          if (!confirm(`¿Eliminar la imagen de «${item.title}»?`)) return;
          run(async () => {
            await api(`promotions/${item.id}/image`, 'DELETE');
            await refresh();
            setStatus('Imagen de promoción eliminada.', 'success');
          });
        },
        'outline danger-btn'
      )
    );
  }

  const feedback = document.createElement('p');
  feedback.setAttribute('role', 'status');
  form.append(label, actions, feedback);

  bindUpload(form, `promotions/${item.id}/image`, 'image/jpeg', 5, feedback, async () => {
    await refresh();
    setStatus('Imagen de promoción guardada.', 'success');
  });

  wrapper.append(form);
  return wrapper;
}

function renderProductRow(item, form) {
  const row = createElement('div', '', 'admin-row');
  const meta = createElement('div', '', 'admin-row-info');

  const titleLine = createElement('div', '', 'admin-row-title');
  titleLine.append(
    createElement('strong', item.name),
    createElement('span', item.category, 'badge'),
    createElement('span', money.format(item.price), 'price')
  );

  const badges = createElement('div', '', 'admin-row-badges');
  badges.append(
    createElement('span', item.visible ? 'Visible' : 'Oculto', `badge ${item.visible ? 'badge-ok' : 'badge-muted'}`),
    createElement('span', item.available ? 'Disponible' : 'Agotado', `badge ${item.available ? 'badge-ok' : 'badge-warn'}`)
  );
  meta.append(titleLine, badges);

  const tools = createElement('div', '', 'admin-actions');
  tools.append(
    button(item.available ? 'Marcar agotado' : 'Marcar disponible', () =>
      run(async () => {
        await api(`products/${item.id}`, 'PATCH', { available: !item.available });
        await refresh();
        setStatus(`«${item.name}» actualizado.`, 'success');
      })
    ),
    button(item.visible ? 'Ocultar' : 'Mostrar', () =>
      run(async () => {
        await api(`products/${item.id}`, 'PATCH', { visible: !item.visible });
        await refresh();
        setStatus(`Visibilidad de «${item.name}» actualizada.`, 'success');
      })
    ),
    button('Editar', () => {
      fill(form, item);
      setEditingBanner('products', item.name);
      form.scrollIntoView({ behavior: 'smooth', block: 'center' });
      form.querySelector('input:not([type=hidden])').focus();
    }),
    button(
      'Eliminar',
      () => {
        if (!confirm(`¿Eliminar «${item.name}»?`)) return;
        run(async () => {
          await api(`products/${item.id}`, 'DELETE');
          if (form.elements.id.value === item.id) form.reset();
          await refresh();
          setStatus('Plato eliminado.', 'success');
        });
      },
      'outline danger-btn'
    )
  );

  row.append(meta, tools);
  return row;
}

function renderPromotionRow(item, form) {
  const row = createElement('div', '', 'admin-row');
  const meta = createElement('div', '', 'admin-row-info');
  const titleLine = createElement('div', '', 'admin-row-title');
  titleLine.append(
    createElement('strong', item.title),
    createElement('span', item.active ? 'Publicada' : 'Inactiva', `badge ${item.active ? 'badge-ok' : 'badge-muted'}`)
  );
  meta.append(titleLine, createElement('p', item.description, 'admin-row-desc'));

  const tools = createElement('div', '', 'admin-actions');
  tools.append(
    button(item.active ? 'Pausar' : 'Publicar', () =>
      run(async () => {
        await api(`promotions/${item.id}`, 'PATCH', { active: !item.active });
        await refresh();
        setStatus(`Promoción «${item.title}» actualizada.`, 'success');
      })
    ),
    button('Editar', () => {
      fill(form, item);
      setEditingBanner('promotions', item.title);
      form.scrollIntoView({ behavior: 'smooth', block: 'center' });
      form.querySelector('input:not([type=hidden])').focus();
    }),
    button(
      'Eliminar',
      () => {
        if (!confirm(`¿Eliminar «${item.title}»?`)) return;
        run(async () => {
          await api(`promotions/${item.id}`, 'DELETE');
          if (form.elements.id.value === item.id) form.reset();
          await refresh();
          setStatus('Promoción eliminada.', 'success');
        });
      },
      'outline danger-btn'
    )
  );

  row.append(meta, tools, promoUpload(item));
  return row;
}

async function refresh({ contact = false } = {}) {
  const data = await api('admin');
  $('login').hidden = true;
  $('panel').hidden = false;
  $('logout').hidden = false;

  if (contact) fill($('settings'), data.settings);
  showCarta(data.media.carta);
  renderSummary(data);

  const category = $('products').elements.category;
  const selected = category.value;
  category.replaceChildren(...data.categories.map(name => new Option(name, name)));
  if (data.categories.includes(selected)) category.value = selected;

  const productsForm = $('products');
  $('products-list').replaceChildren(
    ...(data.products.length
      ? data.products.map(item => renderProductRow(item, productsForm))
      : [createElement('p', 'No hay platos cargados.', 'muted-text')])
  );

  const promotionsForm = $('promotions');
  $('promotions-list').replaceChildren(
    ...(data.promotions.length
      ? data.promotions.map(item => renderPromotionRow(item, promotionsForm))
      : [createElement('p', 'No hay promociones cargadas.', 'muted-text')])
  );
}

async function run(work) {
  setStatus('');
  try {
    await work();
  } catch (error) {
    setStatus(error.message, 'error');
  }
}

function submit(form, work) {
  form.addEventListener('submit', event => {
    event.preventDefault();
    if (event.submitter?.disabled) return;
    const submitBtn = event.submitter || form.querySelector('button');
    submitBtn.disabled = true;
    run(() => work(controls(form))).finally(() => {
      submitBtn.disabled = false;
    });
  });
}

submit($('login'), async data => {
  await api('login', 'POST', data);
  $('login').reset();
  await refresh({ contact: true });
  setStatus('Sesión iniciada.', 'success');
});

$('logout').addEventListener('click', () =>
  run(async () => {
    await api('logout', 'POST');
    for (const collection of collections) $(collection).reset();
    showLogin();
    setStatus('Sesión cerrada.', 'success');
  })
);

submit($('settings'), async data => {
  fill($('settings'), await api('settings', 'PUT', data));
  await refresh();
  setStatus('Información de contacto guardada.', 'success');
});

bindUpload($('carta-upload'), 'carta', 'application/pdf', 15, $('carta-feedback'), async () => {
  await refresh();
  $('carta-feedback').textContent = 'Carta publicada correctamente.';
  setStatus('Carta PDF actualizada.', 'success');
});

$('carta-delete').addEventListener('click', () => {
  if (!confirm('¿Eliminar la carta PDF publicada?')) return;
  run(async () => {
    await api('carta', 'DELETE');
    await refresh();
    $('carta-feedback').textContent = '';
    setStatus('Carta PDF eliminada.', 'success');
  });
});

for (const collection of collections) {
  const form = $(collection);
  form.addEventListener('reset', () => {
    form.elements.id.value = '';
    setEditingBanner(collection, '');
  });
  submit(form, async ({ id, ...data }) => {
    await api(id ? `${collection}/${id}` : collection, id ? 'PUT' : 'POST', data);
    form.reset();
    await refresh();
    setStatus('Cambios guardados.', 'success');
  });
}

refresh({ contact: true }).catch(error => {
  if ($('login').hidden) setStatus(error.message, 'error');
});
