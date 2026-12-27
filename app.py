from flask import (
    Flask,
    render_template,
    request,
    Response,
    stream_with_context,
    jsonify,
)
from werkzeug.utils import secure_filename
from PIL import Image
import io
from dotenv import load_dotenv
import json
import os

from google import genai
from google.genai import types

# Load environment variables from .env file
load_dotenv()

ALLOWED_EXTENSIONS = {"png", "jpg", "jpeg"}
TAISE_ALLOWED_EXTENSIONS = {"pdf", "txt", "md"}
MAX_TAISE_FILE_BYTES = 10 * 1024 * 1024  # 10 MB in-memory cap
MODEL_NAME = "gemini-3.8-flash"

client = genai.Client(api_key=os.getenv("GOOGLE_API_KEY"))
chat_session = client.chats.create(model=MODEL_NAME)

app = Flask(__name__, static_folder='static', template_folder='templates')

next_message = ""
next_image = ""


def allowed_file(filename, allowed_extensions=ALLOWED_EXTENSIONS):
    """Returns if a filename is supported via its extension"""
    _, ext = os.path.splitext(filename)
    return ext.lstrip('.').lower() in allowed_extensions


@app.route("/upload", methods=["POST"])
def upload_file():
    """Takes in a file, checks if it is valid,
    and saves it for the next request to the API
    """
    global next_image

    if "file" not in request.files:
        return jsonify(success=False, message="No file part")

    file = request.files["file"]

    if file.filename == "":
        return jsonify(success=False, message="No selected file")
    if file and allowed_file(file.filename):
        filename = secure_filename(file.filename)

        # Read the file stream into a BytesIO object
        file_stream = io.BytesIO(file.read())
        file_stream.seek(0)
        next_image = Image.open(file_stream)

        return jsonify(
            success=True,
            message="File uploaded successfully and added to the conversation",
            filename=filename,
        )
    return jsonify(success=False, message="File type not allowed")


@app.route("/", methods=["GET"])
def index():
    """Renders the main homepage for the app"""
    return render_template("index.html", chat_history=chat_session.get_history())


@app.route("/chat", methods=["POST"])
def chat():
    """
    Takes in the message the user wants to send
    to the Gemini API, saves it
    """
    global next_message
    next_message = request.json["message"]
    print(chat_session.get_history())

    return jsonify(success=True)


@app.route("/stream", methods=["GET"])
def stream():
    """
    Streams the response from the server for
    both multi-modal and plain text requests
    """
    def generate():
        global next_message
        global next_image
        assistant_response_content = ""

        if next_image != "":
            response = chat_session.send_message_stream([next_message, next_image])
            next_image = ""
        else:
            response = chat_session.send_message_stream(next_message)
            next_message = ""

        for chunk in response:
            if chunk.text:
                assistant_response_content += chunk.text
                yield f"data: {json.dumps(chunk.text)}\n\n"

    return Response(stream_with_context(generate()),
                    mimetype="text/event-stream")


@app.route("/taise", methods=["GET"])
def taise():
    """Renders the TAISE Visual Concept Explainer page"""
    return render_template("taise.html")


@app.route("/taise/explain", methods=["POST"])
def taise_explain():
    """Explains a TAISE / AI safety concept with an analogy, 3 takeaways, and a Mermaid diagram."""
    concept = (request.form.get("concept") or "").strip()
    if not concept:
        return jsonify(success=False, error="Please enter a TAISE or AI safety concept."), 400

    prompt_parts = [
        (
            "You are a friendly TAISE (Trustworthy AI / AI Safety & Ethics) tutor explaining "
            "concepts to non-coders.\n"
            f"Concept to explain: {concept}\n\n"
            "Return ONLY a valid JSON object with these exact keys:\n"
            '- "explanation": A clear, plain-English explanation (2-3 short paragraphs) that '
            "includes a vivid real-world analogy. Avoid unnecessary jargon; if you use a technical "
            "term, define it immediately.\n"
            '- "takeaways": An array of exactly 3 short, memorable bullet-point strings.\n'
            '- "mermaid": Valid Mermaid.js flowchart syntax (prefer `flowchart TD` or `flowchart LR`) '
            "that visually illustrates the concept or its steps. Quote node labels that contain "
            "parentheses, brackets, or punctuation (e.g., `A[\"Label (detail)\"]`). Do NOT wrap in "
            "markdown code fences and do NOT include HTML tags, click handlers, or JavaScript.\n"
            "If study guide content is attached below, ground your explanation and diagram in it."
        )
    ]

    source_filename = None
    study_file = request.files.get("study_file")
    if study_file and study_file.filename:
        if not allowed_file(study_file.filename, TAISE_ALLOWED_EXTENSIONS):
            return (
                jsonify(
                    success=False,
                    error="Unsupported file type. Please upload a .pdf, .txt, or .md file.",
                ),
                400,
            )

        # Read strictly in memory—never save uploaded study files to disk
        file_bytes = study_file.read(MAX_TAISE_FILE_BYTES + 1)
        if len(file_bytes) > MAX_TAISE_FILE_BYTES:
            return (
                jsonify(
                    success=False,
                    error="File is too large. Please upload a file under 10 MB.",
                ),
                400,
            )

        source_filename = secure_filename(study_file.filename)
        _, ext = os.path.splitext(source_filename)
        ext = ext.lstrip(".").lower()

        if ext == "pdf":
            prompt_parts.append(
                types.Part.from_bytes(data=file_bytes, mime_type="application/pdf")
            )
        else:
            excerpt = file_bytes.decode("utf-8", errors="replace")[:60000]
            prompt_parts.append(f"\nStudy guide excerpt ({source_filename}):\n{excerpt}")

    try:
        response = client.models.generate_content(
            model=MODEL_NAME,
            contents=prompt_parts,
            config=types.GenerateContentConfig(
                response_mime_type="application/json",
                temperature=0.4,
            ),
        )
        raw_text = (response.text or "").strip()
        if raw_text.startswith("```"):
            raw_text = raw_text.strip("`").removeprefix("json").strip()
        result = json.loads(raw_text)
    except json.JSONDecodeError:
        return (
            jsonify(
                success=False,
                error="The model returned an unexpected format. Please try again.",
            ),
            502,
        )
    except Exception as exc:
        return jsonify(success=False, error=f"Gemini API error: {exc}"), 500

    explanation = str(result.get("explanation") or "").strip()
    raw_takeaways = result.get("takeaways") or []
    takeaways = [str(item).strip() for item in raw_takeaways if str(item).strip()][:3]
    mermaid_code = str(result.get("mermaid") or "").strip()

    # Strip accidental markdown fences around Mermaid code
    if mermaid_code.startswith("```"):
        lines = mermaid_code.splitlines()
        if lines and lines[0].startswith("```"):
            lines = lines[1:]
        if lines and lines[-1].strip() == "```":
            lines = lines[:-1]
        mermaid_code = "\n".join(lines).strip()

    return jsonify(
        success=True,
        concept=concept,
        explanation=explanation,
        takeaways=takeaways,
        mermaid=mermaid_code,
        source_filename=source_filename,
    )
