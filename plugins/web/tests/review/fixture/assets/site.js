// Cairnfile site behavior: copy buttons and the two-step trial signup.
const root = document.documentElement;
const DRAFT_KEY = "cairnfile.signup-draft";
const WORKSPACE_KEY = "cairnfile.workspace";
const STEPS = ["team", "account", "done"];
const TRIAL_DAYS = 14;
const DAY_MS = 24 * 60 * 60 * 1000;

document.querySelectorAll(".copy-button").forEach(setUpCopyButton);
const signup = document.querySelector(".signup");
if (signup) setUpSignup(signup);
linkToWorkspace();

/** reads the saved trial workspace, or returns null when there is none, it has expired, or storage is unavailable */
function readWorkspace() {
  try {
    const workspace = JSON.parse(localStorage.getItem(WORKSPACE_KEY) ?? "null");
    if (!workspace?.teamName) return null;
    if (daysLeft(workspace) > 0) return workspace;
    localStorage.removeItem(WORKSPACE_KEY);
  } catch {
    // unreadable storage means there is no workspace to return to
  }

  return null;
}

/** counts the trial days a workspace has left, zero once it has expired */
function daysLeft(workspace) {
  const ageDays = Math.floor((Date.now() - Date.parse(workspace.createdAt)) / DAY_MS);

  return Math.max(0, TRIAL_DAYS - ageDays);
}

/** points every trial link at the workspace once one exists, so a finished trial is one tap away */
function linkToWorkspace() {
  if (readWorkspace() === null) return;
  document.querySelectorAll('a[href="/signup"]').forEach((link) => {
    link.textContent = "Open your workspace";
  });
}

/** copies the neighboring code block and confirms in place */
function setUpCopyButton(button) {
  const code = button.parentElement.querySelector("code");
  button.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(code.textContent);
      button.textContent = "Copied";
    } catch {
      const range = document.createRange();
      range.selectNodeContents(code);
      getSelection().removeAllRanges();
      getSelection().addRange(range);
      button.textContent = "Selected";
    }
    setTimeout(() => {
      button.textContent = "Copy";
    }, 2000);
  });
}

/** wires the team and account steps, validation, and draft handling */
function setUpSignup(container) {
  const forms = {
    team: container.querySelector('[data-step="team"]'),
    account: container.querySelector('[data-step="account"]'),
  };
  const done = container.querySelector('[data-step="done"]');
  const alert = container.querySelector("[data-form-alert]");
  const title = container.querySelector("[data-signup-title]");
  const lede = container.querySelector("[data-signup-lede]");
  const signupIntro = { title: title.textContent, lede: lede.innerHTML };
  const sessionDraft = root.dataset.signupDraft === "session";
  const inlineErrors = root.dataset.signupErrors === "inline";

  container.querySelector("[data-step-next]").addEventListener("click", (event) => {
    event.preventDefault();
    advance();
  });
  forms.team.addEventListener("submit", (event) => {
    event.preventDefault();
    advance();
  });
  container.querySelector("[data-step-back]").addEventListener("click", () => {
    if (sessionDraft && history.state?.from === "team") {
      history.back();

      return;
    }
    if (sessionDraft) history.replaceState(null, "", "#team");
    show("team", true);
  });
  forms.account.addEventListener("submit", (event) => {
    event.preventDefault();
    if (!validate(forms.account)) return;
    finish();
  });

  done.querySelector("[data-done-edit]").addEventListener("click", () => {
    done.dataset.ready = "false";
    if (sessionDraft) {
      saveDraft();
      history.replaceState(null, "", "#team");
    }
    show("team", true);
  });
  if (inlineErrors) {
    container.addEventListener("input", recheck);
    container.addEventListener("change", recheck);
  }

  const saved = readWorkspace();
  if (saved) {
    fill(saved);
    describeWorkspace(saved, true);
    if (!sessionDraft) show("done", false);
  }
  if (sessionDraft) {
    if (saved && resumesEdit()) done.dataset.ready = "false";
    if (done.dataset.ready !== "true") restoreDraft();
    container.addEventListener("input", saveDraft);
    container.addEventListener("change", saveDraft);
    addEventListener("popstate", () => show(stepFromAddress(), true));
    show(stepFromAddress(), false);
  }

  function advance() {
    if (!validate(forms.team)) return;
    if (sessionDraft) history.pushState({ from: "team" }, "", "#account");
    show("account", true);
  }

  function finish() {
    const values = { ...readValues(forms.team), ...readValues(forms.account) };
    delete values.password;
    const workspace = { ...values, createdAt: readWorkspace()?.createdAt ?? new Date().toISOString() };
    let kept = true;
    try {
      localStorage.setItem(WORKSPACE_KEY, JSON.stringify(workspace));
      sessionStorage.removeItem(DRAFT_KEY);
    } catch {
      kept = false;
    }
    describeWorkspace(workspace, kept);
    linkToWorkspace();
    if (sessionDraft) history.replaceState(null, "", "#done");
    show("done", true);
  }

  /** shows one step and moves focus to its heading when the visitor caused the change */
  function show(step, moveFocus) {
    const target = stepToShow(step);
    forms.team.hidden = target !== "team";
    forms.account.hidden = target !== "account";
    done.hidden = target !== "done";
    alert.hidden = true;
    container.querySelectorAll("[data-progress]").forEach((item) => {
      if (item.dataset.progress === target) item.setAttribute("aria-current", "step");
      else item.removeAttribute("aria-current");
    });
    container.querySelector(".progress").hidden = target === "done";
    if (target !== "done") {
      title.textContent = signupIntro.title;
      lede.innerHTML = signupIntro.lede;
    }
    if (moveFocus) container.querySelector(`[data-step="${target}"] .form-title`).focus();
  }

  /** tells whether a reload interrupted "Change details": the address names a form step and a draft is waiting */
  function resumesEdit() {
    return ["team", "account"].includes(stepFromAddress(null)) && hasDraft();
  }

  function hasDraft() {
    try {
      return sessionStorage.getItem(DRAFT_KEY) !== null;
    } catch {
      return false;
    }
  }

  /** a finished trial always opens its workspace; the account step needs a valid team step first */
  function stepToShow(step) {
    if (done.dataset.ready === "true") return "done";
    if (step === "account" && isValid(forms.team)) return "account";

    return "team";
  }

  function describeWorkspace(workspace, kept) {
    const days = daysLeft(workspace);
    title.textContent = "Your trial workspace";
    lede.textContent = kept
      ? `${days === 1 ? "1 day" : `${days} days`} left. It is kept in this browser: choose “Open your workspace” on any page to come back.`
      : "This browser blocked saving, so the workspace lasts until you leave this page.";
    done.querySelector("[data-done-title]").textContent = `${workspace.teamName} is ready`;
    done.querySelector("[data-done-summary]").textContent = `Set up by ${workspace.fullName}, ${workspace.email}.`;
    done.querySelector("[data-done-repository]").textContent = workspace.repository;
    done.querySelector("[data-done-config]").textContent =
      `project = "${workspace.repository.split("/").pop()}"\nchecklist = "RELEASE.md"`;
    done.dataset.ready = "true";
  }

  function stepFromAddress(fallback = "team") {
    const step = location.hash.slice(1);

    return STEPS.includes(step) ? step : fallback;
  }

  /** checks one step; reports problems in the configured style and returns whether it passed */
  function validate(form) {
    const problems = [...form.querySelectorAll("[data-field]")]
      .map((field) => ({ field, message: problemFor(field.querySelector("input, select")) }))
      .filter((entry) => entry.message !== "");
    form.querySelectorAll("[data-field]").forEach((field) => clearError(field));
    if (problems.length === 0) {
      alert.hidden = true;

      return true;
    }
    if (inlineErrors) {
      problems.forEach(({ field, message }) => showError(field, message));
      summarize(problems.map(({ field }) => field));
      problems[0].field.querySelector("input, select").focus();
    } else {
      form.reset();
      alert.textContent = "Something went wrong. Please check the form and try again.";
      alert.hidden = false;
      alert.scrollIntoView({ block: "nearest" });
    }

    return false;
  }

  /** lists the fields still marked wrong, or hides the summary when none are left */
  function summarize(fields) {
    const names = fields.map((field) => field.querySelector("label").textContent.replace(/[:.].*$/, ""));
    alert.textContent = `${names.length === 1 ? "1 field needs" : `${names.length} fields need`} attention: ${names.join(", ")}.`;
    alert.hidden = names.length === 0;
  }

  /** clears a marked field as soon as its value becomes valid, and keeps its message current until then */
  function recheck(event) {
    const field = event.target.closest("[data-field]");
    if (field === null || event.target.getAttribute("aria-invalid") !== "true") return;
    const message = problemFor(event.target);
    if (message === "") clearError(field);
    else showError(field, message);
    const form = field.closest("form");
    summarize([...form.querySelectorAll("[data-field]")].filter((entry) => entry.querySelector('[aria-invalid="true"]')));
  }

  function isValid(form) {
    return [...form.querySelectorAll("[data-field] input, [data-field] select")].every((control) => problemFor(control) === "");
  }

  /** describes what is wrong with one control and how to fix it, or returns an empty string */
  function problemFor(control) {
    const value = control.type === "checkbox" ? control.checked : control.value.trim();
    switch (control.name) {
      case "teamName":
        if (value.length < 2) return "Enter a team name of 2 to 40 characters. It appears on your workspace.";
        break;
      case "repository":
        if (value === "") return "Enter your main repository, like github.com/acme/api.";
        if (!/^[\w.-]+(\/[\w.-]+){2,}$/.test(value.replace(/^https?:\/\//, "")))
          return "Use the form host/owner/name, like github.com/acme/api. This address is missing a part.";
        break;
      case "teamSize":
        if (value === "") return "Choose a team size, or “Just me”.";
        break;
      case "fullName":
        if (value === "") return "Enter your full name. It appears on your workspace.";
        break;
      case "email":
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value))
          return "Enter an email address with an @ and a domain, like ana@example.com.";
        break;
      case "password":
        if (control.value.length < 10)
          return `Use at least 10 characters. This one has ${control.value.length}.`;
        break;
      case "terms":
        if (!value) return "Accept the trial terms to create a workspace.";
        break;
      default:
        break;
    }

    return "";
  }

  function showError(field, message) {
    const control = field.querySelector("input, select");
    const error = field.querySelector(".field-error");
    error.textContent = message;
    error.hidden = false;
    control.setAttribute("aria-invalid", "true");
    control.setAttribute("aria-describedby", [control.dataset.hint, error.id].filter(Boolean).join(" "));
  }

  function clearError(field) {
    const control = field.querySelector("input, select");
    const error = field.querySelector(".field-error");
    if (control.dataset.hint === undefined) control.dataset.hint = control.getAttribute("aria-describedby") ?? "";
    if (error) error.hidden = true;
    control.removeAttribute("aria-invalid");
    if (control.dataset.hint) control.setAttribute("aria-describedby", control.dataset.hint);
    else control.removeAttribute("aria-describedby");
  }

  function readValues(form) {
    const values = {};
    form.querySelectorAll("input, select").forEach((control) => {
      values[control.name] = control.type === "checkbox" ? control.checked : control.value;
    });

    return values;
  }

  function saveDraft() {
    const values = { ...readValues(forms.team), ...readValues(forms.account) };
    delete values.password;
    try {
      sessionStorage.setItem(DRAFT_KEY, JSON.stringify(values));
    } catch {
      // without storage the draft lasts until the tab closes, as an unsaved form would
    }
  }

  function restoreDraft() {
    try {
      fill(JSON.parse(sessionStorage.getItem(DRAFT_KEY) ?? "{}"));
    } catch {
      // an unreadable draft starts the form empty
    }
    if (!inlineErrors) return;
    container.querySelectorAll("[data-field]").forEach((field) => {
      const control = field.querySelector("input, select");
      if (control.type === "checkbox" || control.value === "" || problemFor(control) === "") return;
      clearError(field);
      showError(field, problemFor(control));
    });
  }

  /** puts saved values back into both steps; a password is never among them */
  function fill(values) {
    container.querySelectorAll("input, select").forEach((control) => {
      if (!(control.name in values)) return;
      if (control.type === "checkbox") control.checked = values[control.name] === true;
      else control.value = values[control.name];
    });
  }
}
