import shutil
import uuid
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Optional

from fastapi import FastAPI, File, Header, HTTPException, Request, Response, UploadFile
from pydantic import BaseModel

from .transcript import TimedEntry, merge_chunk_entries


ROOT = Path(__file__).resolve().parents[1]
TMP_ROOT = ROOT / "tmp"
MODELS_ROOT = ROOT / "models"
LISTEN_ADDRESS = "127.0.0.1:8765"
app = FastAPI(title="Bilibili Digest Local Transcriber", docs_url=None, redoc_url=None)

paired_origin: Optional[str] = None
paired_token: Optional[str] = None


class PairRequest(BaseModel):
    token: str


class JobRequest(BaseModel):
    video: dict[str, Any]


@dataclass
class Job:
    job_id: str
    video: dict[str, Any]
    directory: Path
    chunks: list[tuple[float, Path]] = field(default_factory=list)


jobs: dict[str, Job] = {}


def extension_origin(request: Request) -> str:
    origin = request.headers.get("origin", "")
    if not origin.startswith("chrome-extension://"):
        raise HTTPException(403, "Only the paired Chrome extension may use this service.")
    return origin


def cors(response: Response, request: Request) -> None:
    origin = request.headers.get("origin")
    allowed_before_pairing = not paired_origin and origin and origin.startswith("chrome-extension://")
    if origin and (origin == paired_origin or allowed_before_pairing):
        response.headers["Access-Control-Allow-Origin"] = origin
        response.headers["Access-Control-Allow-Headers"] = "Content-Type, X-BD-Local-Token"
        response.headers["Access-Control-Allow-Methods"] = "GET, POST, OPTIONS"


def require_token(request: Request, token: Optional[str]) -> None:
    if not paired_token or token != paired_token:
        raise HTTPException(401, "Pair this extension before starting transcription.")
    if extension_origin(request) != paired_origin:
        raise HTTPException(403, "This browser extension is not paired with the local service.")


def read_job(job_id: str) -> Job:
    job = jobs.get(job_id)
    if not job:
        raise HTTPException(404, "Transcription job was not found.")
    return job


def cleanup_job(job_id: str) -> None:
    job = jobs.pop(job_id, None)
    if job:
        shutil.rmtree(job.directory, ignore_errors=True)


def transcript_entry(entry: TimedEntry, index: int) -> dict[str, Any]:
    return {
        "id": f"local-{index}-{round(entry.start * 1000)}",
        "start": entry.start,
        "end": entry.end,
        "duration": max(0.0, entry.end - entry.start),
        "text": entry.text,
    }


@app.options("/{path:path}")
def preflight(path: str, request: Request, response: Response) -> dict[str, bool]:
    cors(response, request)
    return {"ok": True}


@app.get("/v1/health")
def health() -> dict[str, str]:
    return {"status": "ready", "listenAddress": LISTEN_ADDRESS}


@app.post("/v1/pair")
def pair(request: Request, payload: PairRequest, response: Response) -> dict[str, str]:
    global paired_origin, paired_token
    origin = extension_origin(request)
    if not payload.token or len(payload.token) < 16:
        raise HTTPException(400, "Pairing token is invalid.")
    if paired_origin and (origin != paired_origin or payload.token != paired_token):
        raise HTTPException(403, "This local service is already paired with another extension.")
    paired_origin = origin
    paired_token = payload.token
    cors(response, request)
    return {"status": "paired"}


@app.post("/v1/jobs")
def create_job(
    request: Request,
    payload: JobRequest,
    response: Response,
    x_bd_local_token: Optional[str] = Header(default=None),
) -> dict[str, str]:
    require_token(request, x_bd_local_token)
    bvid = str(payload.video.get("bvid", "")).strip()
    cid = str(payload.video.get("cid", "")).strip()
    if not bvid or not cid:
        raise HTTPException(400, "Bilibili bvid and cid are required.")
    job_id = uuid.uuid4().hex
    directory = TMP_ROOT / job_id
    directory.mkdir(parents=True, exist_ok=False)
    jobs[job_id] = Job(job_id, payload.video, directory)
    cors(response, request)
    return {"jobId": job_id}


@app.post("/v1/jobs/{job_id}/chunks")
async def accept_chunk(
    job_id: str,
    request: Request,
    response: Response,
    offset: float,
    file: UploadFile = File(...),
    x_bd_local_token: Optional[str] = Header(default=None),
) -> dict[str, bool]:
    require_token(request, x_bd_local_token)
    if offset < 0:
        raise HTTPException(400, "Chunk offset must not be negative.")
    job = read_job(job_id)
    chunk_path = job.directory / f"{len(job.chunks):06d}.webm"
    with chunk_path.open("wb") as destination:
        while data := await file.read(1024 * 1024):
            destination.write(data)
    job.chunks.append((offset, chunk_path))
    cors(response, request)
    return {"accepted": True}


def transcribe(job: Job) -> list[TimedEntry]:
    from faster_whisper import WhisperModel

    MODELS_ROOT.mkdir(parents=True, exist_ok=True)
    model = WhisperModel(
        "small",
        device="cpu",
        compute_type="int8",
        download_root=str(MODELS_ROOT),
        local_files_only=True,
    )
    chunks: list[tuple[float, list[TimedEntry]]] = []
    for offset, audio_path in sorted(job.chunks, key=lambda chunk: chunk[0]):
        segments, _info = model.transcribe(str(audio_path), vad_filter=True)
        chunks.append(
            (
                offset,
                [TimedEntry(segment.start, segment.end, segment.text) for segment in segments],
            )
        )
    return merge_chunk_entries(chunks)


@app.post("/v1/jobs/{job_id}/complete")
def complete_job(
    job_id: str,
    request: Request,
    response: Response,
    x_bd_local_token: Optional[str] = Header(default=None),
) -> dict[str, Any]:
    require_token(request, x_bd_local_token)
    job = read_job(job_id)
    try:
        entries = transcribe(job)
        cors(response, request)
        return {"source": "local-whisper", "language": "und", "entries": [transcript_entry(entry, index) for index, entry in enumerate(entries)]}
    finally:
        cleanup_job(job_id)


@app.post("/v1/jobs/{job_id}/cancel")
def cancel_job(
    job_id: str,
    request: Request,
    response: Response,
    x_bd_local_token: Optional[str] = Header(default=None),
) -> dict[str, bool]:
    require_token(request, x_bd_local_token)
    cleanup_job(job_id)
    cors(response, request)
    return {"cancelled": True}


if __name__ == "__main__":
    import uvicorn

    uvicorn.run(app, host="127.0.0.1", port=8765)
