import importlib.util
import unittest
from pathlib import Path

spec = importlib.util.spec_from_file_location('question_skill', Path(__file__).resolve().parent.parent / 'question-skill.py')
question_skill = importlib.util.module_from_spec(spec)
spec.loader.exec_module(question_skill)
asks = question_skill.asks


class Questions(unittest.TestCase):
    def test_a_message_ending_in_a_question_mark_asks(self):
        self.assertTrue(asks('the lead runs next-pair.sh at the end?'))

    def test_a_question_word_with_no_question_mark_asks(self):
        self.assertTrue(asks('why does the lead run next-pair.sh'))

    def test_a_suggestion_phrased_as_a_question_asks(self):
        self.assertTrue(asks("can't light/dark be a switch"))

    def test_a_question_after_an_instruction_asks(self):
        self.assertTrue(asks('start an engineer on this. is there a rule for which Mac'))

    def test_a_question_opened_with_so_asks(self):
        self.assertTrue(asks('so when an engineer stalls, the lead clears it'))


class Instructions(unittest.TestCase):
    def test_a_plain_instruction_does_not_ask(self):
        self.assertFalse(asks('start an engineer on this'))

    def test_an_instruction_starting_with_do_does_not_ask(self):
        self.assertFalse(asks('do the release now'))

    def test_a_question_mark_inside_a_url_does_not_ask(self):
        self.assertFalse(asks('open https://example.com/page?id=3 and fix the header'))

    def test_a_slash_command_does_not_ask(self):
        self.assertFalse(asks('/open-session what did we do?'))

    def test_a_question_word_inside_a_sentence_does_not_ask(self):
        self.assertFalse(asks('file a ticket for what the lead missed'))


if __name__ == '__main__':
    unittest.main()
