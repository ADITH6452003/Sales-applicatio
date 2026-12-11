import asyncio
import os
import unittest
from unittest.mock import patch

from fastapi import HTTPException

from main import NavigationRequest, local_reply, navigation, require_internal_token


class NavigationAssistantTests(unittest.TestCase):
    def test_local_reply_uses_only_allowlisted_destinations(self):
        reply, destination = local_reply("Where can I verify a bank transfer?")
        self.assertIn("Payments", reply)
        self.assertEqual(destination, "payments")

    def test_local_reply_resolves_new_sale_and_unknown_queries(self):
        self.assertEqual(local_reply("I need to create a sale")[1], "new_sale")
        self.assertIsNone(local_reply("What is the revenue today?")[1])

    def test_internal_endpoint_requires_shared_token(self):
        with patch.dict(os.environ, {"ASSISTANT_SERVICE_TOKEN": "test-token"}):
            with self.assertRaises(HTTPException) as error:
                require_internal_token("wrong-token")
        self.assertEqual(error.exception.status_code, 401)

    def test_navigation_response_uses_local_mode_without_gemini_key(self):
        with patch.dict(os.environ, {"ASSISTANT_SERVICE_TOKEN": "test-token"}, clear=True):
            result = asyncio.run(
                navigation(NavigationRequest(message="Show the branches"), "test-token")
            )
        self.assertEqual(result.mode, "local")
        self.assertEqual(result.destination, "branches")
        self.assertEqual(result.destinationLabel, "Branches")


if __name__ == "__main__":
    unittest.main()
