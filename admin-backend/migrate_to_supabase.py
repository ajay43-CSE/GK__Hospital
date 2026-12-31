from datetime import datetime, timezone
import json
import os
from pathlib import Path
import re
import shutil

import psycopg
from psycopg.types.json import Jsonb

import app as hospital


UPLOAD_PATH_PATTERN = re.compile(
    r"^/(?:public|static)/uploads/(doctor-\d+-[a-f0-9]{16}\.(?:jpg|jpeg|png|webp))$"
)


def read_source_data():
    if not hospital.DATA_FILE.is_file():
        raise FileNotFoundError(
            f"Local hospital data was not found at {hospital.DATA_FILE}."
        )
    with hospital.DATA_FILE.open("r", encoding="utf-8") as source_file:
        data = json.load(source_file)
    if not isinstance(data, dict):
        raise ValueError("Local hospital data must contain a JSON object.")
    required_lists = ("departments", "doctors", "appointments", "contacts")
    if any(not isinstance(data.get(name), list) for name in required_lists):
        raise ValueError("Local hospital data is missing a required record list.")
    return data


def backup_source_data():
    backup_dir = hospital.DATA_DIR / "backups"
    backup_dir.mkdir(parents=True, exist_ok=True)
    timestamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%S%fZ")
    backup_path = backup_dir / f"hospital_data-{timestamp}.json"
    shutil.copy2(hospital.DATA_FILE, backup_path)
    return backup_path


def prepare_doctor_images(data):
    hospital.normalize_doctor_images(data)
    for doctor in data.get("doctors", []):
        image_url = doctor.get("image")
        if not isinstance(image_url, str):
            continue
        match = UPLOAD_PATH_PATTERN.fullmatch(image_url)
        if not match:
            continue
        filename = match.group(1)
        image_path = hospital.BASE_DIR / "public" / "uploads" / filename
        if not image_path.is_file():
            raise FileNotFoundError(
                f"Uploaded doctor image referenced by doctor {doctor.get('id')} is missing."
            )
        content_type = {
            ".jpg": "image/jpeg",
            ".jpeg": "image/jpeg",
            ".png": "image/png",
            ".webp": "image/webp",
        }[image_path.suffix.lower()]
        doctor["image"] = hospital.upload_supabase_object(
            f"migrated/{filename}",
            image_path.read_bytes(),
            content_type,
            upsert=True,
        )
    return data


def migrate():
    database_url = os.environ.get("DATABASE_URL", "").strip()
    if not database_url:
        raise RuntimeError("Set DATABASE_URL to the Supabase PostgreSQL connection string.")
    if not hospital.SUPABASE_URL or not hospital.SUPABASE_SERVICE_ROLE_KEY:
        raise RuntimeError(
            "Set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY before migrating doctor photos."
        )

    source_data = read_source_data()
    backup_path = backup_source_data()
    print(f"Created a local backup before migration: {backup_path}")

    with psycopg.connect(database_url, connect_timeout=10) as connection:
        connection.execute(
            """
            create table if not exists public.hospital_state (
                id smallint primary key check (id = 1),
                data jsonb not null,
                updated_at timestamptz not null default now()
            )
            """
        )
        existing = connection.execute(
            "select id from public.hospital_state where id = 1 for update"
        ).fetchone()
        if existing:
            raise RuntimeError(
                "Production already contains hospital data; refusing to overwrite it."
            )

        migrated_data = prepare_doctor_images(source_data)
        connection.execute(
            "insert into public.hospital_state (id, data) values (1, %s)",
            (Jsonb(migrated_data),),
        )
        stored_data = connection.execute(
            "select data from public.hospital_state where id = 1"
        ).fetchone()
        if stored_data is None or stored_data[0] != migrated_data:
            raise RuntimeError("The PostgreSQL data verification did not match the imported records.")

    print(
        "Imported "
        f"{len(migrated_data['departments'])} departments, "
        f"{len(migrated_data['doctors'])} doctors, "
        f"{len(migrated_data['appointments'])} appointments, and "
        f"{len(migrated_data['contacts'])} enquiries."
    )


if __name__ == "__main__":
    migrate()
