function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (character) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;"
  })[character]);
}

async function apiRequest(url, options = {}) {
  const response = await fetch(url, options);
  if (response.status === 401) {
    window.location.href = "/admin/login";
    throw new Error("Please sign in again.");
  }
  const body = await response.text();
  if (!body.trim()) throw new Error("The server returned an empty response.");
  let result;
  try {
    result = JSON.parse(body);
  } catch {
    throw new Error("The server returned an invalid response.");
  }
  if (!result || typeof result !== "object" || Array.isArray(result)) {
    throw new Error("The server returned an invalid response.");
  }
  if (!response.ok || result.success === false) {
    throw new Error(result.message || result.error || "The request could not be completed.");
  }
  return result;
}

async function uploadDoctorPhoto(file) {
  const ticket = await apiRequest("/api/doctor-photo-uploads", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ filename: file.name })
  });
  const response = await fetch(ticket.uploadUrl, {
    method: "PUT",
    headers: {
      "Content-Type": ticket.contentType,
      "x-upsert": "false"
    },
    body: file
  });
  if (!response.ok) {
    throw new Error(`Doctor photo upload failed (HTTP ${response.status}).`);
  }
  const verification = await apiRequest("/api/doctor-photo-uploads/complete", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ path: ticket.path })
  });
  return verification.publicUrl;
}

function showMessage(element, text, type = "success") {
  if (!element) return;
  element.textContent = text;
  element.className = `message ${type}`;
}

async function loadDepartments() {
  const result = await apiRequest("/api/departments");
  return result.departments;
}

async function loadDoctors() {
  const result = await apiRequest("/api/doctors");
  return result.doctors;
}

async function initializeDepartmentPage() {
  const form = document.getElementById("departmentForm");
  const list = document.getElementById("departmentList");
  const message = document.getElementById("departmentMessage");
  const cancelEdit = document.getElementById("cancelDepartmentEdit");
  if (!form || !list) return;
  let editingId = null;

  async function refresh() {
    const departments = await loadDepartments();
    const doctors = await loadDoctors();
    list.innerHTML = departments.map((department) => {
      const count = doctors.filter((doctor) => doctor.departmentId === department.id).length;
      return `<article class="info-card">
        <div><strong>${escapeHtml(department.name)}</strong><div class="meta">${escapeHtml(department.description)} · ${count} doctors</div></div>
        <div class="item-actions"><button type="button" class="button-secondary" data-edit-department="${escapeHtml(department.id)}">Edit</button><button type="button" class="button-danger" data-delete-department="${escapeHtml(department.id)}">Delete</button></div>
      </article>`;
    }).join("") || "<p>No departments have been added.</p>";

    list.querySelectorAll("[data-edit-department]").forEach((button) => {
      button.addEventListener("click", () => {
        const department = departments.find((item) => item.id === button.dataset.editDepartment);
        if (!department) return;
        editingId = department.id;
        document.getElementById("departmentName").value = department.name;
        document.getElementById("departmentDescription").value = department.description;
        form.querySelector('[type="submit"]').textContent = "Update Department";
        cancelEdit.hidden = false;
        form.scrollIntoView({ behavior: "smooth", block: "center" });
      });
    });

    list.querySelectorAll("[data-delete-department]").forEach((button) => {
      button.addEventListener("click", async () => {
        if (!window.confirm("Delete this department? Departments with doctors assigned cannot be deleted.")) return;
        try {
          const result = await apiRequest(`/api/departments/${encodeURIComponent(button.dataset.deleteDepartment)}`, { method: "DELETE" });
          showMessage(message, result.message);
          await refresh();
        } catch (error) {
          showMessage(message, error.message, "error");
        }
      });
    });
  }

  function resetForm() {
    editingId = null;
    form.reset();
    form.querySelector('[type="submit"]').textContent = "Save Department";
    cancelEdit.hidden = true;
  }

  if (cancelEdit) cancelEdit.addEventListener("click", resetForm);
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const payload = {
      name: document.getElementById("departmentName").value.trim(),
      description: document.getElementById("departmentDescription").value.trim()
    };
    try {
      const result = await apiRequest(editingId ? `/api/departments/${encodeURIComponent(editingId)}` : "/api/departments", {
        method: editingId ? "PUT" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload)
      });
      showMessage(message, result.message);
      resetForm();
      await refresh();
    } catch (error) {
      showMessage(message, error.message, "error");
    }
  });

  await refresh();
}

async function initializeDoctorPage() {
  const form = document.getElementById("doctorForm");
  const list = document.getElementById("doctorList");
  const message = document.getElementById("doctorMessage");
  const departmentSelect = document.getElementById("doctorDepartment");
  const editDialog = document.getElementById("doctorEditDialog");
  const editForm = document.getElementById("doctorEditForm");
  const editMessage = document.getElementById("doctorEditMessage");
  const saveButton = document.getElementById("saveDoctorEdit");
  const imagePreview = document.getElementById("doctorImagePreview");
  const imageInput = document.getElementById("editDoctorImage");
  const imageFileInput = document.getElementById("editDoctorImageFile");
  const profileDialog = document.getElementById("doctorProfileDialog");
  const profileMessage = document.getElementById("doctorProfileMessage");
  const profileContent = document.getElementById("doctorProfileContent");
  const profileEditButton = document.getElementById("editDoctorProfile");
  if (!form || !list || !departmentSelect || !editDialog || !editForm || !saveButton ||
      !profileDialog || !profileMessage || !profileContent || !profileEditButton) return;
  const uploadConfig = await apiRequest("/api/config");
  const useDirectUploads = uploadConfig.directDoctorPhotoUploads === true;
  let previewObjectUrl = null;
  let departmentRecords = [];

  function setPreview(source) {
    imagePreview.src = source || "/image-fallback.svg";
  }

  function releasePreviewObjectUrl() {
    if (previewObjectUrl) {
      URL.revokeObjectURL(previewObjectUrl);
      previewObjectUrl = null;
    }
  }

  function setEditLoading(loading) {
    editForm.classList.toggle("is-loading", loading);
    saveButton.disabled = loading;
    saveButton.textContent = loading ? "Loading..." : "Save Changes";
    editForm.querySelectorAll("input, select, textarea, #cancelDoctorEdit, #closeDoctorEdit")
      .forEach((control) => { control.disabled = loading; });
  }

  function closeEditDialog() {
    releasePreviewObjectUrl();
    editDialog.close();
    editForm.reset();
    delete editDialog.dataset.doctorId;
    editMessage.textContent = "";
    editMessage.className = "message";
    setPreview("");
    setEditLoading(false);
  }

  function setProfileField(id, value) {
    const text = value === undefined || value === null || value === "" ? "Not specified" : String(value);
    document.getElementById(id).textContent = text;
  }

  async function openDoctorProfile(button) {
    const doctorId = button.dataset.viewDoctor;
    button.disabled = true;
    profileDialog.dataset.doctorId = doctorId;
    profileContent.hidden = true;
    showMessage(profileMessage, "Loading doctor profile...", "");
    profileDialog.showModal();
    try {
      const result = await apiRequest(`/api/doctors/${encodeURIComponent(doctorId)}`);
      const doctor = result.doctor;
      if (!doctor || String(doctor.id) !== String(doctorId)) {
        throw new Error("The selected doctor's profile could not be loaded.");
      }
      const department = departmentRecords.find((item) => String(item.id) === String(doctor.departmentId));
      const image = document.getElementById("doctorProfileImage");
      image.src = doctor.image || "/image-fallback.svg";
      image.alt = `Profile image for ${doctor.name || "doctor"}`;
      document.getElementById("doctorProfileName").textContent = doctor.name || "Doctor";
      document.getElementById("doctorProfileSpecialty").textContent = doctor.specialty || "Specialization not specified";
      setProfileField("doctorProfileDepartment", department ? department.name : doctor.departmentId);
      setProfileField("doctorProfileEducation", doctor.education);
      setProfileField("doctorProfileExperience", doctor.experience);
      setProfileField("doctorProfileFee", doctor.consultationFee);
      setProfileField("doctorProfileAvailability", doctor.availability);
      setProfileField("doctorProfileHours", doctor.consultationHours);
      setProfileField("doctorProfileLanguages", doctor.languages);
      setProfileField("doctorProfileBranch", doctor.branch || doctor.location);
      setProfileField(
        "doctorProfileAppointmentAvailability",
        typeof doctor.appointmentAvailability === "boolean"
          ? doctor.appointmentAvailability ? "Available" : "Unavailable"
          : "Not specified"
      );
      setProfileField(
        "doctorProfileStatus",
        typeof doctor.isActive === "boolean" ? doctor.isActive ? "Active" : "Inactive" : "Not specified"
      );
      setProfileField("doctorProfilePhone", doctor.contactPhone);
      setProfileField("doctorProfileEmail", doctor.email);
      setProfileField("doctorProfileBio", doctor.bio);
      setProfileField("doctorProfileConsultation", doctor.consultation);
      profileContent.hidden = false;
      profileMessage.textContent = "";
      profileMessage.className = "message doctor-profile-message";
    } catch (error) {
      showMessage(profileMessage, error.message || "Unable to load the doctor profile.", "error");
    } finally {
      button.disabled = false;
    }
  }

  async function refresh() {
    const [departments, doctors] = await Promise.all([loadDepartments(), loadDoctors()]);
    departmentRecords = departments;
    departmentSelect.innerHTML = departments.map((department) =>
      `<option value="${escapeHtml(department.id)}">${escapeHtml(department.name)}</option>`
    ).join("");
    const editDepartmentSelect = document.getElementById("editDoctorDepartment");
    editDepartmentSelect.innerHTML = departmentSelect.innerHTML;
    list.innerHTML = doctors.map((doctor) => {
      const department = departments.find((item) => item.id === doctor.departmentId);
      return `<article class="info-card">
        <div class="doctor-admin-meta"><img src="${escapeHtml(doctor.image || "/image-fallback.svg")}" alt="" loading="lazy">
          <div><strong>${escapeHtml(doctor.name)}</strong><div class="meta">${escapeHtml(doctor.specialty)} · ${escapeHtml(department ? department.name : doctor.departmentId)} · ${escapeHtml(doctor.experience)}</div><div class="meta">${doctor.isActive === false ? "Inactive" : "Active"} · ${doctor.appointmentAvailability === false ? "Not accepting appointments" : "Appointment availability not restricted"}</div></div>
        </div>
        <div class="item-actions"><button type="button" class="button-secondary" data-view-doctor="${doctor.id}">View Profile</button><button type="button" class="button-secondary" data-edit-doctor="${doctor.id}">Edit</button><button type="button" class="button-danger" data-delete-doctor="${doctor.id}">Delete</button></div>
      </article>`;
    }).join("") || "<p>No doctors have been added.</p>";

    list.querySelectorAll("[data-view-doctor]").forEach((button) => {
      button.addEventListener("click", () => openDoctorProfile(button));
    });

    list.querySelectorAll("[data-edit-doctor]").forEach((button) => {
      button.addEventListener("click", async () => {
        const doctorId = button.dataset.editDoctor;
        button.disabled = true;
        editForm.reset();
        releasePreviewObjectUrl();
        editMessage.textContent = "Loading doctor details...";
        editMessage.className = "message";
        saveButton.textContent = "Loading...";
        editDialog.showModal();
        setEditLoading(true);
        try {
          const result = await apiRequest(`/api/doctors/${encodeURIComponent(doctorId)}`);
          const doctor = result.doctor;
          if (!doctor || String(doctor.id) !== String(doctorId)) {
            throw new Error("The selected doctor could not be loaded.");
          }
          editDialog.dataset.doctorId = String(doctor.id);
          document.getElementById("editDoctorName").value = doctor.name || "";
          document.getElementById("editDoctorDepartment").value = doctor.departmentId || "";
          document.getElementById("editDoctorSpecialty").value = doctor.specialty || "";
          document.getElementById("editDoctorEducation").value = doctor.education || "";
          document.getElementById("editDoctorExperience").value = doctor.experience || "";
          document.getElementById("editDoctorFee").value = doctor.consultationFee ?? "";
          document.getElementById("editDoctorAvailability").value = doctor.availability || "";
          document.getElementById("editDoctorHours").value = doctor.consultationHours || "";
          document.getElementById("editDoctorPhone").value = doctor.contactPhone || "";
          document.getElementById("editDoctorEmail").value = doctor.email || "";
          document.getElementById("editDoctorLanguages").value = doctor.languages || "";
          document.getElementById("editDoctorBranch").value = doctor.branch || doctor.location || "";
          document.getElementById("editDoctorAppointmentAvailability").value =
            typeof doctor.appointmentAvailability === "boolean" ? String(doctor.appointmentAvailability) : "";
          document.getElementById("editDoctorActive").value =
            typeof doctor.isActive === "boolean" ? String(doctor.isActive) : "";
          document.getElementById("editDoctorBio").value = doctor.bio || "";
          document.getElementById("editDoctorConsultation").value = doctor.consultation || "";
          imageInput.value = doctor.image || "";
          editDialog.dataset.currentImage = doctor.image || "";
          setPreview(doctor.image);
          editMessage.textContent = "";
          editMessage.className = "message";
        } catch (error) {
          showMessage(editMessage, error.message || "Unable to load doctor details.", "error");
        } finally {
          setEditLoading(false);
          button.disabled = false;
        }
      });
    });

    list.querySelectorAll("[data-delete-doctor]").forEach((button) => {
      button.addEventListener("click", async () => {
        if (!window.confirm("Delete this doctor?")) return;
        try {
          const result = await apiRequest(`/api/doctors/${button.dataset.deleteDoctor}`, { method: "DELETE" });
          showMessage(message, result.message);
          await refresh();
        } catch (error) {
          showMessage(message, error.message, "error");
        }
      });
    });

    list.querySelectorAll(".doctor-admin-meta img").forEach((image) => {
      image.addEventListener("error", () => {
        image.src = "/image-fallback.svg";
        image.alt = "Doctor image unavailable";
      }, { once: true });
    });
  }

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const payload = new FormData();
    [
      ["name", "doctorName"],
      ["departmentId", "doctorDepartment"],
      ["specialty", "doctorSpecialty"],
      ["experience", "doctorExperience"],
      ["education", "doctorEducation"],
      ["availability", "doctorAvailability"],
      ["consultationHours", "doctorHours"],
      ["image", "doctorImage"],
      ["bio", "doctorBio"],
      ["consultation", "doctorConsultation"],
      ["location", "doctorLocation"]
    ].forEach(([key, id]) => payload.append(key, document.getElementById(id).value.trim()));
    const imageFile = document.getElementById("doctorImageFile");
    try {
      if (imageFile && imageFile.files[0]) {
        if (useDirectUploads) {
          showMessage(message, "Uploading doctor photo...", "");
          payload.set("image", await uploadDoctorPhoto(imageFile.files[0]));
        } else {
          payload.append("imageFile", imageFile.files[0]);
        }
      }
      const result = await apiRequest("/api/doctors", {
        method: "POST",
        body: payload
      });
      showMessage(message, result.message);
      form.reset();
      await refresh();
    } catch (error) {
      showMessage(message, error.message, "error");
    }
  });

  imagePreview.addEventListener("error", () => {
    imagePreview.src = "/image-fallback.svg";
  });
  imageInput.addEventListener("input", () => {
    setPreview(imageInput.value.trim() || editDialog.dataset.currentImage || "");
  });
  imageFileInput.addEventListener("change", () => {
    releasePreviewObjectUrl();
    const selectedImage = imageFileInput.files[0];
    if (!selectedImage) {
      setPreview(imageInput.value.trim() || editDialog.dataset.currentImage || "");
      return;
    }
    previewObjectUrl = URL.createObjectURL(selectedImage);
    setPreview(previewObjectUrl);
  });
  document.getElementById("cancelDoctorEdit").addEventListener("click", closeEditDialog);
  document.getElementById("closeDoctorEdit").addEventListener("click", closeEditDialog);
  document.getElementById("backToDoctors").addEventListener("click", () => profileDialog.close());
  document.getElementById("closeDoctorProfile").addEventListener("click", () => profileDialog.close());
  document.getElementById("doctorProfileImage").addEventListener("error", (event) => {
    event.currentTarget.src = "/image-fallback.svg";
  });
  profileEditButton.addEventListener("click", () => {
    const doctorId = profileDialog.dataset.doctorId;
    profileDialog.close();
    const editButton = Array.from(list.querySelectorAll("[data-edit-doctor]"))
      .find((button) => button.dataset.editDoctor === doctorId);
    if (editButton) editButton.click();
  });
  editDialog.addEventListener("cancel", (event) => {
    event.preventDefault();
    closeEditDialog();
  });
  editDialog.addEventListener("close", releasePreviewObjectUrl);

  editForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    const doctorId = editDialog.dataset.doctorId;
    if (!doctorId) {
      showMessage(editMessage, "Load a doctor before saving changes.", "error");
      return;
    }
    const payload = new FormData(editForm);
    payload.set("location", document.getElementById("editDoctorBranch").value.trim());
    for (const field of ["appointmentAvailability", "isActive"]) {
      if (!payload.get(field)) payload.delete(field);
    }
    saveButton.disabled = true;
    saveButton.textContent = "Saving...";
    showMessage(editMessage, "Saving doctor details...", "");
    try {
      const selectedImage = imageFileInput.files[0];
      if (selectedImage && useDirectUploads) {
        showMessage(editMessage, "Uploading doctor photo...", "");
        payload.set("image", await uploadDoctorPhoto(selectedImage));
        payload.delete("imageFile");
      }
      const result = await apiRequest(`/api/doctors/${encodeURIComponent(doctorId)}`, {
        method: "PUT",
        body: payload
      });
      showMessage(message, result.message || "Doctor updated successfully.");
      await refresh();
      closeEditDialog();
    } catch (error) {
      showMessage(editMessage, error.message || "Failed to update doctor.", "error");
    } finally {
      saveButton.disabled = false;
      saveButton.textContent = "Save Changes";
    }
  });

  await refresh();
}

async function initializeAppointmentsPage() {
  const container = document.getElementById("appointmentList");
  if (!container) return;
  const [appointmentsResult, departments, doctors] = await Promise.all([
    apiRequest("/api/appointments"),
    loadDepartments(),
    loadDoctors()
  ]);
  const appointments = appointmentsResult.appointments.slice().reverse();
  container.innerHTML = `<table><thead><tr><th>Patient</th><th>Department / Doctor</th><th>Date / Time</th><th>Contact</th><th>Reason</th><th>Status</th><th>Review</th></tr></thead><tbody>${appointments.map((appointment) => {
    const department = departments.find((item) => item.id === appointment.department);
    const doctor = doctors.find((item) => item.id === Number(appointment.doctorId));
    return `<tr>
      <td>${escapeHtml(appointment.patientName)}</td>
      <td>${escapeHtml(department ? department.name : appointment.department)}<br>${escapeHtml(doctor ? doctor.name : "Doctor unavailable")}</td>
      <td>${escapeHtml(appointment.date)}<br>${escapeHtml(appointment.time)}</td>
      <td>${escapeHtml(appointment.patientPhone)}<br>${escapeHtml(appointment.patientEmail)}</td>
      <td>${escapeHtml(appointment.message)}</td>
      <td><span class="status-tag ${escapeHtml(appointment.status)}">${escapeHtml(appointment.status)}</span></td>
      <td>${appointment.status === "pending" ? `<div class="item-actions"><button type="button" data-status="approved" data-id="${appointment.id}">Approve</button><button type="button" class="button-danger" data-status="rejected" data-id="${appointment.id}">Reject</button></div>` : "—"}</td>
    </tr>`;
  }).join("")}</tbody></table>`;
  container.querySelectorAll("[data-status]").forEach((button) => {
    button.addEventListener("click", async () => {
      try {
        await apiRequest(`/api/appointments/${button.dataset.id}`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ status: button.dataset.status })
        });
        window.location.reload();
      } catch (error) {
        window.alert(error.message);
      }
    });
  });
}

async function initializeEnquiriesPage() {
  const container = document.getElementById("enquiryList");
  if (!container) return;
  const result = await apiRequest("/api/contacts");
  const contacts = Array.isArray(result.contacts) ? result.contacts : [];
  container.innerHTML = contacts.slice().reverse().map((contact) => {
    const status = contact.status === "resolved" ? "resolved" : "open";
    const message = contact.message || contact.query || "";
    return `
    <article class="info-card enquiry-card">
      <div>
        <strong>${escapeHtml(contact.name)}</strong>
        <div class="meta">${escapeHtml(contact.email)} · ${escapeHtml(contact.mobile || "Mobile not provided")} · ${escapeHtml(contact.department || "Department not provided")} · ${escapeHtml(contact.createdAt || "Date unavailable")}</div>
        <h3>${escapeHtml(contact.subject || "Enquiry")}</h3>
        <p>${escapeHtml(message)}</p>
      </div>
      <div class="item-actions">
        <span class="status-tag ${status}">${status === "resolved" ? "Handled" : "Open"}</span>
        <button type="button" data-contact-id="${escapeHtml(contact.id)}" data-next-status="${status === "resolved" ? "open" : "resolved"}">${status === "resolved" ? "Reopen" : "Mark handled"}</button>
      </div>
    </article>`;
  }).join("") || "<p>Your inbox is empty.</p>";
  container.querySelectorAll("[data-contact-id]").forEach((button) => {
    button.addEventListener("click", async () => {
      try {
        await apiRequest(`/api/contacts/${button.dataset.contactId}`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ status: button.dataset.nextStatus })
        });
        await initializeEnquiriesPage();
      } catch (error) {
        window.alert(error.message);
      }
    });
  });
}

function initializeAdminTheme() {
  const toggle = document.getElementById("themeToggle");
  const label = document.getElementById("themeToggleLabel");
  if (!toggle || !label) return;

  const icons = Array.from(toggle.querySelectorAll("[data-theme-icon]"));
  function applyTheme(theme, persist = true) {
    const currentTheme = theme === "light" ? "light" : "dark";
    const nextTheme = currentTheme === "dark" ? "light" : "dark";
    document.documentElement.dataset.theme = currentTheme;
    toggle.setAttribute("aria-pressed", String(currentTheme === "dark"));
    toggle.setAttribute("aria-label", `Switch to ${nextTheme} mode`);
    toggle.title = `Switch to ${nextTheme} mode`;
    label.textContent = `${nextTheme[0].toUpperCase()}${nextTheme.slice(1)} mode`;
    icons.forEach((icon) => {
      icon.hidden = icon.dataset.themeIcon !== nextTheme;
    });

    if (!persist) return;
    try {
      localStorage.setItem("gk-admin-theme", currentTheme);
    } catch (error) {
      console.warn("Admin theme preference could not be saved.", error);
    }
  }

  applyTheme(document.documentElement.dataset.theme || "dark", false);
  toggle.addEventListener("click", () => {
    const currentTheme = document.documentElement.dataset.theme === "light" ? "light" : "dark";
    applyTheme(currentTheme === "dark" ? "light" : "dark");
  });
}

async function initializeAdminPage() {
  try {
    if (document.getElementById("departmentForm")) await initializeDepartmentPage();
    if (document.getElementById("doctorForm")) await initializeDoctorPage();
    if (document.getElementById("appointmentList")) await initializeAppointmentsPage();
    if (document.getElementById("enquiryList")) await initializeEnquiriesPage();
  } catch (error) {
    const message = document.querySelector(".message");
    if (message) showMessage(message, error.message, "error");
    else console.error(error);
  }
}

initializeAdminTheme();
initializeAdminPage();

function initializeAdminChrome() {
  const toggle = document.querySelector(".sidebar-toggle");
  const sidebar = document.getElementById("adminSidebar");
  const scrim = document.querySelector(".sidebar-scrim");
  const search = document.querySelector(".admin-search");
  if (!toggle || !sidebar || !scrim) return;

  const mobileQuery = window.matchMedia("(max-width: 760px)");
  const setMobileOpen = (open) => {
    document.body.classList.toggle("mobile-nav-open", open);
    toggle.setAttribute("aria-expanded", String(open));
  };
  const setCollapsed = (collapsed) => {
    document.body.classList.toggle("sidebar-collapsed", collapsed);
    toggle.setAttribute("aria-expanded", String(!collapsed));
    toggle.setAttribute("aria-label", collapsed ? "Expand sidebar" : "Collapse sidebar");
    try {
      localStorage.setItem("gk-admin-sidebar-collapsed", String(collapsed));
    } catch (error) {
      console.warn("Sidebar preference could not be saved.", error);
    }
  };

  if (mobileQuery.matches) {
    document.body.classList.remove("sidebar-collapsed");
    toggle.setAttribute("aria-expanded", "false");
    toggle.setAttribute("aria-label", "Open navigation");
  } else {
    try {
      setCollapsed(localStorage.getItem("gk-admin-sidebar-collapsed") === "true");
    } catch (error) {
      console.warn("Sidebar preference could not be loaded.", error);
      setCollapsed(false);
    }
  }

  toggle.addEventListener("click", () => {
    if (mobileQuery.matches) {
      setMobileOpen(!document.body.classList.contains("mobile-nav-open"));
    } else {
      setCollapsed(!document.body.classList.contains("sidebar-collapsed"));
    }
  });
  scrim.addEventListener("click", () => setMobileOpen(false));
  sidebar.querySelectorAll("a").forEach((link) => {
    link.addEventListener("click", () => {
      if (mobileQuery.matches) setMobileOpen(false);
    });
  });
  mobileQuery.addEventListener("change", (event) => {
    setMobileOpen(false);
    if (!event.matches) {
      document.body.classList.remove("sidebar-collapsed");
      try {
        setCollapsed(localStorage.getItem("gk-admin-sidebar-collapsed") === "true");
      } catch (error) {
        console.warn("Sidebar preference could not be loaded.", error);
        setCollapsed(false);
      }
    } else {
      document.body.classList.remove("sidebar-collapsed");
      toggle.setAttribute("aria-expanded", "false");
      toggle.setAttribute("aria-label", "Open navigation");
    }
  });

  if (!search) return;
  const filterPage = () => {
    const query = search.value.trim().toLocaleLowerCase();
    document.querySelectorAll(".cards .card, .card-list .info-card, .table-wrap tbody tr").forEach((item) => {
      item.hidden = Boolean(query) && !item.textContent.toLocaleLowerCase().includes(query);
    });
  };
  search.addEventListener("input", filterPage);
  document.addEventListener("keydown", (event) => {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
      event.preventDefault();
      search.focus();
    }
  });
  const content = document.querySelector(".page-content");
  if (content) new MutationObserver(filterPage).observe(content, { childList: true, subtree: true });
}

initializeAdminChrome();
