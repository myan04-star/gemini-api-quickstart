if (window.mermaid) {
    window.mermaid.initialize({
        startOnLoad: false,
        securityLevel: "strict",
        theme: "default",
    });
}

function escapeText(value) {
    return String(value)
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");
}

function renderSafeMarkdown(element, rawText) {
    if (window.marked && window.DOMPurify) {
        const html = window.marked.parse(rawText, { breaks: true, gfm: true });
        element.innerHTML = window.DOMPurify.sanitize(html);
    } else {
        element.innerHTML = escapeText(rawText).replace(/\n/g, "<br>");
    }
}

async function renderSafeMermaid(container, sourceCode) {
    container.innerHTML = "";
    if (!sourceCode) {
        container.textContent = "No diagram was generated for this concept.";
        return;
    }

    if (!window.mermaid) {
        container.textContent = "Diagram library failed to load.";
        return;
    }

    try {
        const diagramId = `taise-mermaid-${Date.now()}`;
        const { svg } = await window.mermaid.render(diagramId, sourceCode);

        // Strictly sanitize the rendered SVG before inserting into the DOM
        const cleanSvg = window.DOMPurify
            ? window.DOMPurify.sanitize(svg, {
                  USE_PROFILES: { svg: true, svgFilters: true },
                  ADD_TAGS: ["foreignObject"],
              })
            : "";

        if (cleanSvg) {
            container.innerHTML = cleanSvg;
        } else {
            container.textContent = "Diagram could not be safely rendered.";
        }
    } catch (err) {
        console.error("Mermaid render error:", err);
        const notice = document.createElement("p");
        notice.className = "taise-diagram-fallback";
        notice.textContent =
            "Could not render this diagram automatically. Check the Mermaid source below or try explaining the concept again.";
        container.appendChild(notice);
    }
}

document.getElementById("taise-form").addEventListener("submit", async function (event) {
    event.preventDefault();

    const form = event.currentTarget;
    const conceptInput = document.getElementById("concept-input");
    const submitBtn = document.getElementById("taise-submit-btn");
    const statusEl = document.getElementById("taise-status");
    const errorEl = document.getElementById("taise-error");
    const resultsEl = document.getElementById("taise-results");
    const explanationEl = document.getElementById("taise-explanation");
    const takeawaysEl = document.getElementById("taise-takeaways");
    const diagramEl = document.getElementById("taise-diagram");
    const mermaidSourceEl = document.getElementById("taise-mermaid-source");
    const sourceBadgeEl = document.getElementById("taise-source-badge");

    const concept = conceptInput.value.trim();
    if (!concept) {
        return;
    }

    errorEl.classList.add("hidden");
    errorEl.textContent = "";
    resultsEl.classList.add("hidden");
    submitBtn.disabled = true;
    statusEl.textContent = "Generating explanation and diagram...";

    try {
        const formData = new FormData(form);
        const response = await fetch("/taise/explain", {
            method: "POST",
            body: formData,
        });
        const data = await response.json();

        if (!response.ok || !data.success) {
            throw new Error(data.error || "Something went wrong while generating the explanation.");
        }

        renderSafeMarkdown(explanationEl, data.explanation || "");

        takeawaysEl.innerHTML = "";
        (data.takeaways || []).slice(0, 3).forEach((item) => {
            const li = document.createElement("li");
            li.textContent = item;
            takeawaysEl.appendChild(li);
        });

        if (data.source_filename) {
            sourceBadgeEl.textContent = `Source: ${data.source_filename}`;
            sourceBadgeEl.classList.remove("hidden");
        } else {
            sourceBadgeEl.classList.add("hidden");
            sourceBadgeEl.textContent = "";
        }

        mermaidSourceEl.textContent = data.mermaid || "";
        resultsEl.classList.remove("hidden");
        await renderSafeMermaid(diagramEl, data.mermaid || "");

        statusEl.textContent = "";
    } catch (err) {
        errorEl.textContent = err.message || "Request failed. Please try again.";
        errorEl.classList.remove("hidden");
        statusEl.textContent = "";
    } finally {
        submitBtn.disabled = false;
    }
});
