import importlib.util
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

import app as hospital
from werkzeug.security import generate_password_hash


PROJECT_ROOT = Path(__file__).resolve().parent.parent


class FakeCursor:
    def __init__(self, row=None):
        self.row = row
        self.rowcount = 1

    def fetchone(self):
        return self.row


class FakeConnection:
    def __init__(self, data):
        self.data = data
        self.queries = []
        self.committed = False
        self.closed = False

    def execute(self, query, parameters=None):
        self.queries.append(query)
        if query.startswith("SELECT"):
            return FakeCursor((self.data,))
        self.data = parameters[0].obj
        return FakeCursor()

    def commit(self):
        self.committed = True

    def rollback(self):
        pass

    def close(self):
        self.closed = True


class FakeResponse:
    def __init__(self, content):
        self.content = content
        self.status = 200

    def read(self, size=-1):
        return self.content if size < 0 else self.content[:size]

    def __enter__(self):
        return self

    def __exit__(self, *_args):
        return None


class DeploymentConfigTests(unittest.TestCase):
    def test_vercel_without_database_does_not_create_ephemeral_data(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            data_file = Path(temp_dir) / "hospital_data.json"
            with patch.object(hospital, "IS_VERCEL", True), patch.object(
                hospital, "DATABASE_URL", ""
            ), patch.object(hospital, "DATA_FILE", data_file):
                with self.assertRaisesRegex(RuntimeError, "DATABASE_URL"):
                    hospital.read_data()

            self.assertFalse(data_file.exists())

    def test_postgres_mutations_lock_shared_state_until_response_commit(self):
        state = {
            "departments": [{"id": "cardiology", "name": "Cardiology", "description": "Heart care"}],
            "doctors": [],
            "appointments": [],
            "contacts": [],
        }
        connection = FakeConnection(state)
        client = hospital.app.test_client()
        with client.session_transaction() as session:
            session["admin_authenticated"] = True

        def request_database_connection():
            hospital.g.hospital_data_connection = connection
            return connection, False

        with patch.object(hospital, "IS_VERCEL", True), patch.object(
            hospital, "DATABASE_URL", "postgresql://test"
        ), patch.object(
            hospital, "database_connection", side_effect=request_database_connection
        ):
            response = client.post(
                "/api/departments",
                json={"name": "Neurology", "description": "Brain care"},
            )

        self.assertEqual(response.status_code, 201)
        self.assertIn("FOR UPDATE", connection.queries[0])
        self.assertTrue(connection.queries[1].startswith("UPDATE public.hospital_state"))
        self.assertTrue(connection.committed)
        self.assertTrue(connection.closed)

    def test_signed_photo_upload_bypasses_vercel_and_validates_storage_bytes(self):
        png = bytes.fromhex(
            "89504e470d0a1a0a0000000d4948445200000001000000010804000000"
            "b51c0c020000000b4944415478da6364f80f00050001012718e366"
            "0000000049454e44ae426082"
        )

        def storage_request(request, timeout):
            if request.method == "POST":
                relative_url = request.full_url.split("/storage/v1", 1)[1]
                return FakeResponse(
                    json.dumps({"url": f"{relative_url}?token=temporary-token"}).encode()
                )
            return FakeResponse(png)

        client = hospital.app.test_client()
        with client.session_transaction() as session:
            session["admin_authenticated"] = True

        with patch.object(hospital, "IS_VERCEL", True), patch.object(
            hospital, "SUPABASE_URL", "https://project.supabase.co"
        ), patch.object(
            hospital, "SUPABASE_SERVICE_ROLE_KEY", "test-only-key"
        ), patch.object(
            hospital, "SUPABASE_STORAGE_BUCKET", "doctor-images"
        ), patch.object(
            hospital, "urlopen", side_effect=storage_request
        ):
            ticket_response = client.post(
                "/api/doctor-photo-uploads",
                json={"filename": "profile.png"},
            )
            ticket = ticket_response.get_json()
            upload_url = ticket["uploadUrl"]
            verified_response = client.post(
                "/api/doctor-photo-uploads/complete",
                json={"path": ticket["path"]},
            )

        self.assertEqual(ticket_response.status_code, 200)
        self.assertIn("token=temporary-token", upload_url)
        self.assertEqual(verified_response.status_code, 200)
        self.assertTrue(verified_response.get_json()["publicUrl"].startswith(
            "https://project.supabase.co/storage/v1/object/public/doctor-images/doctor-photos/"
        ))

    def test_vercel_wsgi_entrypoint_serves_current_site_admin_and_assets(self):
        sys.path.insert(0, str(PROJECT_ROOT))
        try:
            spec = importlib.util.spec_from_file_location(
                "gk_hospital_wsgi", PROJECT_ROOT / "wsgi.py"
            )
            wsgi = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(wsgi)
        finally:
            sys.path.remove(str(PROJECT_ROOT))

        client = wsgi.app.test_client()
        for path in ("/", "/about.html", "/admin/login", "/public/style.css", "/doctor-portraits/doctor-1.jpg"):
            with self.subTest(path=path):
                response = client.get(path)
                try:
                    self.assertEqual(response.status_code, 200)
                finally:
                    response.close()

    def test_admin_login_accepts_configured_environment_credentials(self):
        client = hospital.app.test_client()
        with patch.dict(
            "os.environ",
            {
                "GK_ADMIN_USERNAME": "deployment-test-admin",
                "GK_ADMIN_PASSWORD_HASH": generate_password_hash("temporary-test-password"),
            },
        ):
            response = client.post(
                "/admin/login",
                data={
                    "username": "deployment-test-admin",
                    "password": "temporary-test-password",
                },
            )

        self.assertEqual(response.status_code, 302)
        self.assertEqual(response.headers["Location"], "/admin")
        response.close()


if __name__ == "__main__":
    unittest.main()
