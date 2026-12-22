function escapeHtml(text) {
    return text
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");
}

function renderMarkdownAndMath(element, rawText) {
    const mathPlaceholders = [];
    const codePlaceholders = [];

    // 1. Temporarily hide fenced and inline code so math delimiters inside code stay literal
    let protectedText = rawText.replace(/```[\s\S]*?```|`[^`\n]+`/g, (match) => {
        const key = `@@CODE_PLACEHOLDER_${codePlaceholders.length}@@`;
        codePlaceholders.push(match);
        return key;
    });

    // 2. Temporarily hide LaTeX math blocks so Markdown won't alter underscores/asterisks
    const mathPattern = /\$\$[\s\S]+?\$\$|\\\[[\s\S]+?\\\]|\\\([\s\S]+?\\\)|\$(?!\s)(?:\\.|[^$\\\n])+?(?<!\s)\$/g;
    protectedText = protectedText.replace(mathPattern, (match) => {
        const key = `@@MATH_PLACEHOLDER_${mathPlaceholders.length}@@`;
        mathPlaceholders.push(match);
        return key;
    });

    // 3. Restore code blocks for marked to parse
    protectedText = protectedText.replace(/@@CODE_PLACEHOLDER_(\d+)@@/g, (_, idx) => {
        return codePlaceholders[Number(idx)];
    });

    // 4. Convert Markdown to HTML and sanitize against XSS
    const parsedHtml = window.marked
        ? window.marked.parse(protectedText, { breaks: true, gfm: true })
        : escapeHtml(protectedText).replace(/\n/g, "<br>");

    let safeHtml = window.DOMPurify
        ? window.DOMPurify.sanitize(parsedHtml)
        : escapeHtml(rawText).replace(/\n/g, "<br>");

    // 5. Restore HTML-escaped math expressions so KaTeX can render them safely
    safeHtml = safeHtml.replace(/@@MATH_PLACEHOLDER_(\d+)@@/g, (_, idx) => {
        return escapeHtml(mathPlaceholders[Number(idx)]);
    });

    element.innerHTML = safeHtml;

    // 6. Render math notation with KaTeX
    if (window.renderMathInElement) {
        window.renderMathInElement(element, {
            delimiters: [
                { left: "$$", right: "$$", display: true },
                { left: "$", right: "$", display: false },
                { left: "\\(", right: "\\)", display: false },
                { left: "\\[", right: "\\]", display: true },
            ],
            throwOnError: false,
        });
    }
}

document.querySelector("form").addEventListener("submit", function (event) {
    event.preventDefault();
    const messageInput = document.querySelector(
        'textarea[name="message"]'
    );
    const message = messageInput.value.trim();
    const chatContainer = document.querySelector(".messages");

    // Append the user's message to the chat container
    if (message) {
        const roleDiv = document.createElement("div");
        roleDiv.classList.add("message-role");
        roleDiv.classList.add("user");

        roleDiv.textContent = "User";
        chatContainer.appendChild(roleDiv);

        const userMessageDiv = document.createElement("div");
        userMessageDiv.classList.add("user-message");
        userMessageDiv.textContent = message;
        chatContainer.appendChild(userMessageDiv);
    }

    // Clear the message input
    messageInput.value = "";

    // Send the user's message to the server using AJAX
    fetch("/chat", {
        method: "POST",
        headers: {
            "Content-Type": "application/json",
        },
        body: JSON.stringify({ message: message }),
    })
        .then((response) => response.json())
        .then((data) => {
            if (data.success) {
                const roleDiv = document.createElement("div");
                roleDiv.classList.add("message-role");
                roleDiv.classList.add("assistant");

                roleDiv.textContent = "Model";
                chatContainer.appendChild(roleDiv);

                // Prepare the model message container
                const assistantMessageDiv = document.createElement("div");
                assistantMessageDiv.classList.add("assistant-message");
                chatContainer.appendChild(assistantMessageDiv);

                // Accumulate raw Markdown + math text across streamed SSE chunks
                let rawResponseText = "";

                // Open a connection to receive streamed responses
                const eventSource = new EventSource("/stream");
                eventSource.onmessage = function (event) {
                    let chunk = event.data;
                    try {
                        chunk = JSON.parse(event.data);
                    } catch (_) {
                        // Fall back to raw event data if not JSON-encoded
                    }

                    rawResponseText += chunk;
                    renderMarkdownAndMath(assistantMessageDiv, rawResponseText);

                    // Scroll to the bottom of the chat container
                    chatContainer.scrollTop = chatContainer.scrollHeight;
                };
                eventSource.onerror = function () {
                    eventSource.close();
                };
            }
        });
});
