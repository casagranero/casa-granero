// Casa Granero v6 — Visual Storefront + Hybrid SQLite Local DB + GitHub Sync
(function () {
  "use strict";

  const LOCAL_API_URL = "http://127.0.0.1:8765";
  const GITHUB_CATALOG_JSON = "data/catalogo.json";
  const STORAGE_KEY = "casa_granero_products_v6";
  const SESSION_KEY = "cg_admin_session_v6";
  const LOCKOUT_KEY = "cg_admin_lockout_v6";

  const AUTH_SALT = "CG_2026_SALT_KPAZ#99";
  const EXPECTED_USER_HASH = "c047b55e6dc0282638db71a643251853ea9d89be6bfec62ac236699acbd11f05";
  const EXPECTED_PASS_HASH = "4eb34aae9b2b86d9fea8d5ed397606a8e1007787368c0bb5ae989434761d149d";
  const MAX_ATTEMPTS = 4;
  const LOCKOUT_MS = 5 * 60 * 1000;
  const SESSION_TTL_MS = 45 * 60 * 1000;

  let localDbOnline = false;
  let products = [];
  let cart = [];
  let activeCategory = "todos";
  let sidebarCategories = new Set();
  let onlyDiscount = false;
  let maxPriceFilter = 500;
  let searchQuery = "";
  let couponDiscountPct = 0;
  let uploadedImageDataUrl = "";

  const productsGrid = document.getElementById("productsGrid");
  const cartCount = document.getElementById("cartCount");
  const cartDrawer = document.getElementById("cartDrawer");
  const cartOverlay = document.getElementById("cartOverlay");
  const cartItemsEl = document.getElementById("cartItems");
  const cartSubtotalEl = document.getElementById("cartSubtotal");
  const cartDiscountEl = document.getElementById("cartDiscount");
  const discountRowEl = document.getElementById("discountRow");
  const cartTotalEl = document.getElementById("cartTotal");

  const adminPanel = document.getElementById("adminPanel");
  const adminLoginModal = document.getElementById("adminLoginModal");
  const loginAlert = document.getElementById("loginAlert");
  const productAdminForm = document.getElementById("productAdminForm");
  const adminProductList = document.getElementById("adminProductList");
  const adminTotalCount = document.getElementById("adminTotalCount");
  const dbModeBadge = document.getElementById("dbModeBadge");

  async function sha256Hex(message) {
    const msgBuffer = new TextEncoder().encode(message);
    const hashBuffer = await crypto.subtle.digest("SHA-256", msgBuffer);
    const hashArray = Array.from(new Uint8Array(hashBuffer));
    return hashArray.map(b => b.toString(16).padStart(2, "0")).join("");
  }

  function constantTimeEqual(a, b) {
    if (a.length !== b.length) return false;
    let diff = 0;
    for (let i = 0; i < a.length; i++) {
      diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
    }
    return diff === 0;
  }

  function getLockoutState() {
    try {
      return JSON.parse(localStorage.getItem(LOCKOUT_KEY)) || { attempts: 0, lockedUntil: 0 };
    } catch {
      return { attempts: 0, lockedUntil: 0 };
    }
  }

  function setLockoutState(state) {
    localStorage.setItem(LOCKOUT_KEY, JSON.stringify(state));
  }

  function isSessionValid() {
    try {
      const raw = sessionStorage.getItem(SESSION_KEY);
      if (!raw) return false;
      const session = JSON.parse(raw);
      if (!session.token || Date.now() > session.expiresAt) {
        sessionStorage.removeItem(SESSION_KEY);
        return false;
      }
      session.expiresAt = Date.now() + SESSION_TTL_MS;
      sessionStorage.setItem(SESSION_KEY, JSON.stringify(session));
      return true;
    } catch {
      return false;
    }
  }

  function createAdminSession() {
    const randomBytes = new Uint8Array(24);
    crypto.getRandomValues(randomBytes);
    const token = Array.from(randomBytes).map(b => b.toString(16).padStart(2, "0")).join("");
    sessionStorage.setItem(SESSION_KEY, JSON.stringify({
      token,
      expiresAt: Date.now() + SESSION_TTL_MS
    }));
  }

  function destroyAdminSession() {
    sessionStorage.removeItem(SESSION_KEY);
    adminPanel.classList.add("hidden");
  }

  async function checkLocalDb() {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 900);
      const res = await fetch(`${LOCAL_API_URL}/api/health`, { signal: controller.signal });
      clearTimeout(timer);
      localDbOnline = res.ok;
    } catch {
      localDbOnline = false;
    }
    if (dbModeBadge) {
      dbModeBadge.textContent = localDbOnline
        ? "BD Local SQLite Conectada (127.0.0.1:8765)"
        : "Modo GitHub JSON / Caché (BD Local apagada)";
    }
    return localDbOnline;
  }

  async function loadProductsHybrid() {
    await checkLocalDb();

    if (localDbOnline) {
      try {
        const res = await fetch(`${LOCAL_API_URL}/api/products?all=1`);
        if (res.ok) {
          const data = await res.json();
          if (Array.isArray(data)) {
            products = data;
            localStorage.setItem(STORAGE_KEY, JSON.stringify(products));
            renderCatalog();
            if (isSessionValid()) renderAdminTable();
            return;
          }
        }
      } catch (e) {
        console.warn("Error leyendo SQLite local:", e);
      }
    }

    try {
      const res = await fetch(GITHUB_CATALOG_JSON, { cache: "no-store" });
      if (res.ok) {
        const jsonData = await res.json();
        if (Array.isArray(jsonData) && jsonData.length > 0) {
          products = jsonData;
          localStorage.setItem(STORAGE_KEY, JSON.stringify(products));
          renderCatalog();
          if (isSessionValid()) renderAdminTable();
          return;
        }
      }
    } catch {}

    try {
      const cached = JSON.parse(localStorage.getItem(STORAGE_KEY));
      if (Array.isArray(cached) && cached.length > 0) products = cached;
    } catch {}

    renderCatalog();
    if (isSessionValid()) renderAdminTable();
  }

  async function upsertProductHybrid(prodObj) {
    await checkLocalDb();
    if (localDbOnline) {
      await fetch(`${LOCAL_API_URL}/api/products`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(prodObj)
      });
      await loadProductsHybrid();
    } else {
      const idx = products.findIndex(p => p.id === prodObj.id);
      if (idx !== -1) products[idx] = prodObj;
      else products.unshift(prodObj);
      localStorage.setItem(STORAGE_KEY, JSON.stringify(products));
      renderCatalog();
      if (isSessionValid()) renderAdminTable();
    }
  }

  async function deleteProductHybrid(prodId) {
    await checkLocalDb();
    if (localDbOnline) {
      await fetch(`${LOCAL_API_URL}/api/products/${encodeURIComponent(prodId)}`, {
        method: "DELETE"
      });
      await loadProductsHybrid();
    } else {
      products = products.filter(p => p.id !== prodId);
      localStorage.setItem(STORAGE_KEY, JSON.stringify(products));
      renderCatalog();
      if (isSessionValid()) renderAdminTable();
    }
  }

  async function logQueryEvent(eventType, detail) {
    if (!localDbOnline) return;
    try {
      await fetch(`${LOCAL_API_URL}/api/events`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ event_type: eventType, detail })
      });
    } catch {}
  }

  function getFinalPrice(prod) {
    const disc = Number(prod.discount) || 0;
    if (disc <= 0) return Number(prod.price);
    return Number((prod.price * (1 - disc / 100)).toFixed(2));
  }

  function formatCurrency(num) {
    return "$" + Number(num).toFixed(2) + " MXN";
  }

  function escapeHTML(str) {
    return String(str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function renderCatalog() {
    const filtered = products.filter(p => {
      const isActive = p.active === undefined || Number(p.active) === 1;
      if (!isActive) return false;

      const finalPrice = getFinalPrice(p);
      if (finalPrice > maxPriceFilter) return false;

      if (onlyDiscount && Number(p.discount) <= 0) return false;

      const matchesTopCat =
        activeCategory === "todos" ||
        (activeCategory === "ofertas" && Number(p.discount) > 0) ||
        p.category === activeCategory;

      const matchesSidebarCat =
        sidebarCategories.size === 0 || sidebarCategories.has(p.category);

      const q = searchQuery.trim().toLowerCase();
      const matchesSearch =
        !q ||
        p.name.toLowerCase().includes(q) ||
        p.description.toLowerCase().includes(q) ||
        p.category.toLowerCase().includes(q);

      return matchesTopCat && matchesSidebarCat && matchesSearch;
    });

    if (filtered.length === 0) {
      productsGrid.innerHTML = `<p style="grid-column:1/-1;text-align:center;color:#5A5F5B;padding:36px;">No se encontraron productos con esos filtros.</p>`;
      return;
    }

    productsGrid.innerHTML = filtered.map(p => {
      const finalPrice = getFinalPrice(p);
      const hasDiscount = Number(p.discount) > 0;
      const imgSrc = p.image && p.image.trim() ? p.image : "assets/logo-casa-granero.png";

      return `
        <article class="product-card">
          ${hasDiscount ? `<span class="discount-tag">-${p.discount}% OFF</span>` : ""}
          <div class="product-img-wrap">
            <img src="${escapeHTML(imgSrc)}" alt="${escapeHTML(p.name)}" onerror="this.src='assets/logo-casa-granero.png'" />
          </div>
          <div class="product-body">
            <h3 class="product-title">${escapeHTML(p.name)}</h3>
            <p class="product-desc">${escapeHTML(p.description)}</p>
            <div class="product-price-line">
              <span class="price-current">$${finalPrice.toFixed(2)}</span>
              ${hasDiscount ? `<span class="price-old">$${Number(p.price).toFixed(2)}</span>` : ""}
            </div>
            <div class="product-footer">
              <div class="weight-pills">
                <span class="weight-chip">${escapeHTML(p.weight)}</span>
              </div>
              <button class="add-circle-btn" data-add-id="${escapeHTML(p.id)}" title="Agregar a Mi Canasta" aria-label="Agregar ${escapeHTML(p.name)}">+</button>
            </div>
          </div>
        </article>
      `;
    }).join("");
  }

  function addToCart(productId) {
    const prod = products.find(p => p.id === productId);
    if (!prod) return;
    const existing = cart.find(item => item.id === productId);
    if (existing) existing.qty += 1;
    else cart.push({ id: prod.id, qty: 1 });
    updateCartUI();
    openCart();
  }

  function updateCartUI() {
    const totalItems = cart.reduce((acc, item) => acc + item.qty, 0);
    cartCount.textContent = totalItems;

    if (cart.length === 0) {
      cartItemsEl.innerHTML = `<p style="color:#5A5F5B;text-align:center;margin-top:32px;">Tu canasta está vacía.</p>`;
      cartSubtotalEl.textContent = "$0.00";
      cartTotalEl.textContent = "$0.00";
      discountRowEl.classList.add("hidden");
      return;
    }

    let subtotal = 0;
    cartItemsEl.innerHTML = cart.map(item => {
      const prod = products.find(p => p.id === item.id);
      if (!prod) return "";
      const unitPrice = getFinalPrice(prod);
      const lineTotal = unitPrice * item.qty;
      subtotal += lineTotal;

      return `
        <div class="cart-item">
          <div>
            <strong>${escapeHTML(prod.name)}</strong>
            <div style="font-size:0.8rem;color:#5A5F5B;">${escapeHTML(prod.weight)} • $${unitPrice.toFixed(2)} c/u</div>
          </div>
          <div class="qty-controls">
            <button data-qty-id="${escapeHTML(prod.id)}" data-delta="-1">-</button>
            <span>${item.qty}</span>
            <button data-qty-id="${escapeHTML(prod.id)}" data-delta="1">+</button>
          </div>
        </div>
      `;
    }).join("");

    const discountAmount = subtotal * (couponDiscountPct / 100);
    const total = subtotal - discountAmount;

    cartSubtotalEl.textContent = formatCurrency(subtotal);
    if (couponDiscountPct > 0) {
      discountRowEl.classList.remove("hidden");
      cartDiscountEl.textContent = "-" + formatCurrency(discountAmount);
    } else {
      discountRowEl.classList.add("hidden");
    }
    cartTotalEl.textContent = formatCurrency(total);
  }

  function openCart() {
    cartDrawer.classList.add("open");
    cartOverlay.classList.remove("hidden");
  }

  function closeCart() {
    cartDrawer.classList.remove("open");
    cartOverlay.classList.add("hidden");
  }

  function openAdminModal() {
    if (isSessionValid()) {
      unlockAdminPanel();
      return;
    }
    loginAlert.classList.add("hidden");
    document.getElementById("adminLoginForm").reset();
    adminLoginModal.classList.remove("hidden");
    document.getElementById("adminUser").focus();
  }

  function closeAdminModal() {
    adminLoginModal.classList.add("hidden");
  }

  async function unlockAdminPanel() {
    closeAdminModal();
    adminPanel.classList.remove("hidden");
    await checkLocalDb();
    renderAdminTable();
    adminPanel.scrollIntoView({ behavior: "smooth" });
  }

  function showLoginError(msg) {
    loginAlert.textContent = msg;
    loginAlert.classList.remove("hidden");
  }

  document.getElementById("adminLoginForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const lockState = getLockoutState();
    const now = Date.now();

    if (lockState.lockedUntil && now < lockState.lockedUntil) {
      const secsLeft = Math.ceil((lockState.lockedUntil - now) / 1000);
      showLoginError(`Acceso bloqueado temporalmente por seguridad. Intenta en ${secsLeft}s.`);
      return;
    }

    const userInput = document.getElementById("adminUser").value.trim();
    const passInput = document.getElementById("adminPass").value;

    const [uHash, pHash] = await Promise.all([
      sha256Hex(AUTH_SALT + userInput),
      sha256Hex(AUTH_SALT + passInput)
    ]);

    if (constantTimeEqual(uHash, EXPECTED_USER_HASH) && constantTimeEqual(pHash, EXPECTED_PASS_HASH)) {
      setLockoutState({ attempts: 0, lockedUntil: 0 });
      createAdminSession();
      await unlockAdminPanel();
    } else {
      const attempts = (lockState.attempts || 0) + 1;
      if (attempts >= MAX_ATTEMPTS) {
        setLockoutState({ attempts: 0, lockedUntil: now + LOCKOUT_MS });
        showLoginError("Demasiados intentos fallidos. Acceso bloqueado por 5 minutos.");
      } else {
        setLockoutState({ attempts, lockedUntil: 0 });
        showLoginError(`Credenciales incorrectas. Intentos restantes: ${MAX_ATTEMPTS - attempts}.`);
      }
    }
  });

  function renderAdminTable() {
    adminTotalCount.textContent = products.length;
    adminProductList.innerHTML = products.map(p => {
      const finalPrice = getFinalPrice(p);
      const imgSrc = p.image || "assets/logo-casa-granero.png";
      return `
        <tr>
          <td>
            <div class="tbl-prod">
              <img src="${escapeHTML(imgSrc)}" alt="" onerror="this.src='assets/logo-casa-granero.png'" />
              <div>
                <strong>${escapeHTML(p.name)}</strong>
                <div style="font-size:0.76rem;color:#5A5F5B;">${escapeHTML(p.weight)}</div>
              </div>
            </div>
          </td>
          <td>${escapeHTML(p.category)}</td>
          <td>$${finalPrice.toFixed(2)}</td>
          <td>${Number(p.discount) > 0 ? p.discount + "%" : "—"}</td>
          <td>
            <div class="tbl-actions">
              <button type="button" class="btn-xs edit" data-edit-id="${escapeHTML(p.id)}">Editar</button>
              <button type="button" class="btn-xs del" data-del-id="${escapeHTML(p.id)}">Baja</button>
            </div>
          </td>
        </tr>
      `;
    }).join("");
  }

  document.getElementById("prodImageFile").addEventListener("change", (e) => {
    const file = e.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (ev) => {
      const img = new Image();
      img.onload = () => {
        const canvas = document.createElement("canvas");
        const maxDim = 600;
        let w = img.width, h = img.height;
        if (w > maxDim || h > maxDim) {
          if (w > h) { h = Math.round((h * maxDim) / w); w = maxDim; }
          else { w = Math.round((w * maxDim) / h); h = maxDim; }
        }
        canvas.width = w;
        canvas.height = h;
        canvas.getContext("2d").drawImage(img, 0, 0, w, h);
        uploadedImageDataUrl = canvas.toDataURL("image/jpeg", 0.82);
        document.getElementById("imagePreviewImg").src = uploadedImageDataUrl;
        document.getElementById("imagePreviewBox").classList.remove("hidden");
      };
      img.src = ev.target.result;
    };
    reader.readAsDataURL(file);
  });

  productAdminForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!isSessionValid()) {
      alert("Tu sesión administrativa expiró.");
      destroyAdminSession();
      return;
    }

    const idField = document.getElementById("prodId").value;
    const prodObj = {
      id: idField || ("cg-" + Date.now()),
      name: document.getElementById("prodName").value.trim(),
      category: document.getElementById("prodCategory").value,
      weight: document.getElementById("prodWeight").value.trim(),
      price: parseFloat(document.getElementById("prodPrice").value),
      discount: parseInt(document.getElementById("prodDiscount").value || "0", 10),
      description: document.getElementById("prodDesc").value.trim(),
      image: uploadedImageDataUrl || document.getElementById("prodImageUrl").value.trim() || "assets/logo-casa-granero.png",
      active: 1
    };

    await upsertProductHybrid(prodObj);
    resetAdminForm();
  });

  function resetAdminForm() {
    productAdminForm.reset();
    document.getElementById("prodId").value = "";
    uploadedImageDataUrl = "";
    document.getElementById("imagePreviewBox").classList.add("hidden");
    document.getElementById("adminFormTitle").textContent = "Agregar Nuevo Producto";
    document.getElementById("saveProductBtn").textContent = "Guardar Producto";
    document.getElementById("cancelEditBtn").classList.add("hidden");
  }

  document.getElementById("cancelEditBtn").addEventListener("click", resetAdminForm);

  adminProductList.addEventListener("click", async (e) => {
    if (!isSessionValid()) {
      destroyAdminSession();
      return;
    }
    const editId = e.target.getAttribute("data-edit-id");
    const delId = e.target.getAttribute("data-del-id");

    if (editId) {
      const prod = products.find(p => p.id === editId);
      if (!prod) return;
      document.getElementById("prodId").value = prod.id;
      document.getElementById("prodName").value = prod.name;
      document.getElementById("prodCategory").value = prod.category;
      document.getElementById("prodWeight").value = prod.weight;
      document.getElementById("prodPrice").value = prod.price;
      document.getElementById("prodDiscount").value = prod.discount || 0;
      document.getElementById("prodDesc").value = prod.description;
      document.getElementById("prodImageUrl").value = prod.image.startsWith("data:") ? "" : prod.image;
      uploadedImageDataUrl = prod.image.startsWith("data:") ? prod.image : "";

      if (prod.image) {
        document.getElementById("imagePreviewImg").src = prod.image;
        document.getElementById("imagePreviewBox").classList.remove("hidden");
      }
      document.getElementById("adminFormTitle").textContent = "Editar Producto";
      document.getElementById("saveProductBtn").textContent = "Actualizar Producto";
      document.getElementById("cancelEditBtn").classList.remove("hidden");
      productAdminForm.scrollIntoView({ behavior: "smooth" });
    }

    if (delId) {
      const prod = products.find(p => p.id === delId);
      if (prod && confirm(`¿Dar de baja "${prod.name}" del catálogo?`)) {
        await deleteProductHybrid(delId);
      }
    }
  });

  document.getElementById("startLocalDbBtn").addEventListener("click", async () => {
    const startBtn = document.getElementById("startLocalDbBtn");
    const cmd = "/home/kevin/casa-granero-web/local_db_server/iniciar_bd_local.sh";
    startBtn.disabled = true;
    startBtn.textContent = "Conectando BD...";

    const online = await checkLocalDb();
    if (online) {
      await loadProductsHybrid();
      startBtn.disabled = false;
      startBtn.textContent = "Iniciar BD Local";
      alert("¡BD Local SQLite conectada y lista en http://127.0.0.1:8765!");
      return;
    }

    // Intentar lanzar protocolo local si está registrado en Linux Mint
    try {
      const iframe = document.createElement("iframe");
      iframe.style.display = "none";
      iframe.src = "casagranero://start-db";
      document.body.appendChild(iframe);
      setTimeout(() => iframe.remove(), 1200);
    } catch {}

    // Esperar brevemente y volver a verificar conexión
    await new Promise(r => setTimeout(r, 1500));
    const retryOnline = await checkLocalDb();
    startBtn.disabled = false;
    startBtn.textContent = "Iniciar BD Local";

    if (retryOnline) {
      await loadProductsHybrid();
      alert("¡BD Local SQLite iniciada y conectada!");
      return;
    }

    // Si el navegador bloquea el arranque automático por seguridad, copiar comando al portapapeles
    let copied = false;
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(cmd);
        copied = true;
      }
    } catch {}

    alert(
      "Por seguridad del navegador, las páginas web no pueden abrir procesos de Linux directamente sin un lanzador.\n\n" +
      (copied
        ? "✅ Se copió el comando a tu portapapeles. Pégalo en tu terminal (Ctrl+Shift+V) y luego vuelve a presionar 'Iniciar BD Local':\n\n"
        : "Ejecuta este comando en tu terminal y luego vuelve a presionar 'Iniciar BD Local':\n\n") +
      cmd
    );
  });

  document.getElementById("prepareGitBtn").addEventListener("click", async () => {
    await checkLocalDb();
    if (!localDbOnline) {
      alert("La BD local SQLite no está activa. Inicia el servidor local para ejecutar 'Preparar' (git pull --rebase origin main).");
      return;
    }
    try {
      const res = await fetch(`${LOCAL_API_URL}/api/prepare-git`, { method: "POST" });
      const info = await res.json();
      alert(info.message || "Preparación completada.");
      if (info.ok) {
        await loadProductsHybrid();
      }
    } catch (err) {
      alert("Error al ejecutar Preparar: " + err);
    }
  });

  document.getElementById("syncGithubBtn").addEventListener("click", async () => {
    await checkLocalDb();
    if (localDbOnline) {
      const res = await fetch(`${LOCAL_API_URL}/api/sync-github`, { method: "POST" });
      const info = await res.json();
      alert(info.message || "Catálogo sincronizado con data/catalogo.json.");
    } else {
      const blob = new Blob([JSON.stringify(products, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = "catalogo.json";
      a.click();
      URL.revokeObjectURL(url);
      alert("BD local apagada: se descargó catalogo.json. Súbelo a la carpeta data/ en tu repo de GitHub.");
    }
  });

  document.getElementById("resetCatalogBtn").addEventListener("click", async () => {
    if (confirm("¿Recargar catálogo desde data/catalogo.json?")) {
      localStorage.removeItem(STORAGE_KEY);
      await loadProductsHybrid();
    }
  });

  // Storefront interactions
  productsGrid.addEventListener("click", (e) => {
    const id = e.target.getAttribute("data-add-id");
    if (id) addToCart(id);
  });

  cartItemsEl.addEventListener("click", (e) => {
    const id = e.target.getAttribute("data-qty-id");
    const delta = parseInt(e.target.getAttribute("data-delta"), 10);
    if (!id || isNaN(delta)) return;
    const item = cart.find(i => i.id === id);
    if (!item) return;
    item.qty += delta;
    if (item.qty <= 0) cart = cart.filter(i => i.id !== id);
    updateCartUI();
  });

  document.querySelectorAll("[data-filter]").forEach(btn => {
    btn.addEventListener("click", () => {
      activeCategory = btn.getAttribute("data-filter");
      document.querySelectorAll(".pill-btn, .nav-link").forEach(el => el.classList.remove("active"));
      document.querySelectorAll(`[data-filter="${activeCategory}"]`).forEach(el => el.classList.add("active"));
      logQueryEvent("FILTER", activeCategory);
      renderCatalog();
    });
  });

  document.querySelectorAll(".cat-check").forEach(cb => {
    cb.addEventListener("change", () => {
      sidebarCategories.clear();
      document.querySelectorAll(".cat-check:checked").forEach(checked => sidebarCategories.add(checked.value));
      renderCatalog();
    });
  });

  document.getElementById("onlyDiscountCheck").addEventListener("change", (e) => {
    onlyDiscount = e.target.checked;
    renderCatalog();
  });

  const priceRangeInput = document.getElementById("priceRangeInput");
  const priceRangeLabel = document.getElementById("priceRangeLabel");
  priceRangeInput.addEventListener("input", (e) => {
    maxPriceFilter = Number(e.target.value);
    priceRangeLabel.textContent = "$" + maxPriceFilter;
    renderCatalog();
  });

  document.getElementById("gridViewBtn").addEventListener("click", () => {
    productsGrid.classList.remove("list-mode");
    document.getElementById("gridViewBtn").classList.add("active");
    document.getElementById("listViewBtn").classList.remove("active");
  });

  document.getElementById("listViewBtn").addEventListener("click", () => {
    productsGrid.classList.add("list-mode");
    document.getElementById("listViewBtn").classList.add("active");
    document.getElementById("gridViewBtn").classList.remove("active");
  });

  let searchTimer = null;
  document.getElementById("searchInput").addEventListener("input", (e) => {
    searchQuery = e.target.value;
    renderCatalog();
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => logQueryEvent("SEARCH", searchQuery), 500);
  });

  document.getElementById("applyCouponBtn").addEventListener("click", () => {
    const code = document.getElementById("couponInput").value.trim().toUpperCase();
    if (code === "GRANERO10") {
      couponDiscountPct = 10;
      alert("¡Cupón GRANERO10 aplicado (10% de descuento)!");
    } else {
      couponDiscountPct = 0;
      alert("Cupón no válido. Usa GRANERO10 para obtener 10% en tu primera compra.");
    }
    updateCartUI();
  });

  document.getElementById("checkoutWhatsAppBtn").addEventListener("click", () => {
    if (cart.length === 0) {
      alert("Agrega al menos un producto a tu canasta.");
      return;
    }
    let lines = ["Hola *Casa Granero*, quiero realizar el siguiente pedido:", ""];
    let subtotal = 0;
    cart.forEach(item => {
      const prod = products.find(p => p.id === item.id);
      if (!prod) return;
      const price = getFinalPrice(prod);
      const lineTotal = price * item.qty;
      subtotal += lineTotal;
      lines.push(`• ${item.qty}x ${prod.name} (${prod.weight}) — $${lineTotal.toFixed(2)}`);
    });
    const discountAmount = subtotal * (couponDiscountPct / 100);
    const total = subtotal - discountAmount;
    lines.push("");
    if (couponDiscountPct > 0) {
      lines.push(`Descuento aplicado (${couponDiscountPct}%): -$${discountAmount.toFixed(2)}`);
    }
    lines.push(`*Total estimado: $${total.toFixed(2)} MXN*`);
    logQueryEvent("WHATSAPP_CHECKOUT", { total, items: cart.length });
    const url = `https://wa.me/523321993518?text=${encodeURIComponent(lines.join("\n"))}`;
    window.open(url, "_blank", "noopener");
  });

  document.getElementById("newsletterForm").addEventListener("submit", (e) => {
    e.preventDefault();
    const email = document.getElementById("newsletterEmail").value.trim();
    if (!email) return;
    logQueryEvent("NEWSLETTER", email);
    alert(`¡Gracias por unirte al Granero (${email})! Usa el código GRANERO10 al finalizar tu compra para recibir tu 10% de descuento.`);
    e.target.reset();
  });

  document.getElementById("cartBtn").addEventListener("click", openCart);
  document.getElementById("closeCartBtn").addEventListener("click", closeCart);
  cartOverlay.addEventListener("click", closeCart);

  document.getElementById("openAdminModalBtn").addEventListener("click", openAdminModal);
  document.getElementById("headerAdminBtn").addEventListener("click", openAdminModal);
  document.getElementById("closeAdminModalBtn").addEventListener("click", closeAdminModal);
  document.getElementById("logoutAdminBtn").addEventListener("click", destroyAdminSession);

  document.getElementById("togglePassBtn").addEventListener("click", () => {
    const passInput = document.getElementById("adminPass");
    const btn = document.getElementById("togglePassBtn");
    if (passInput.type === "password") {
      passInput.type = "text";
      btn.textContent = "Ocultar";
    } else {
      passInput.type = "password";
      btn.textContent = "Ver";
    }
  });

  loadProductsHybrid();
  updateCartUI();
  if (isSessionValid()) {
    unlockAdminPanel();
  } else if (window.location.hash === "#admin") {
    openAdminModal();
  }
})();
