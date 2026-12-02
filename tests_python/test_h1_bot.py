import unittest
from unittest.mock import patch
from python_port.bot import call_telegram, reply_for

class BotTests(unittest.TestCase):
    def test_only_private_user_chat_and_open_app(self):
        private = {"chat": {"id": 12, "type": "private"}, "from": {"id": 12}, "text": "/start"}
        chat, text, keyboard = reply_for(private, "https://app.example.test")
        self.assertEqual(chat, 12)
        self.assertIn("мини-приложении", text)
        self.assertEqual(keyboard["inline_keyboard"][0][0]["web_app"]["url"], "https://app.example.test")
        self.assertIsNone(reply_for({**private, "chat": {"id": 12, "type": "group"}}, "https://app.example.test"))
        self.assertIsNone(reply_for({**private, "from": {"id": 13}}, "https://app.example.test"))
        self.assertIn("не перенесена", reply_for({**private, "text": "/broadcast"}, "https://app.example.test")[1])
        docs = reply_for({**private, "text": "/docs"}, "https://app.example.test")[1]
        self.assertIn("/docs/privacy", docs)
        self.assertIn("qwertyresgs@tutamail.com", docs)
        help_text = reply_for({**private, "text": "/help"}, "https://app.example.test")[1]
        self.assertIn("/docs", help_text)

    @patch("python_port.bot.urlopen", side_effect=OSError("secret token in exception"))
    def test_network_error_not_returned(self, _mock):
        self.assertIsNone(call_telegram("sensitive-token", "sendMessage", {}))

if __name__ == "__main__":
    unittest.main()
