/** Finance explorer chip terms + finance assistant prompts, per vertical. */

const DEFAULT_EXAMPLES = ['Wastage', 'Salary', 'Unpaid', 'Repairs', 'Stock'];
const DEFAULT_QUESTIONS = [
  'Where is my money leaking?',
  'What are my biggest expenses?',
  'How is my profit this month?',
];

const EXAMPLES: Record<string, string[]> = {
  DUKA: ['Milk', 'Bread', 'Stock', 'Wastage', 'Expenses', 'Unpaid'],
  MINI_MART: ['Milk', 'Bread', 'Stock', 'Wastage', 'Expenses', 'Unpaid'],
  RETAIL: ['Stock', 'Wastage', 'Expenses', 'Unpaid', 'Salary', 'Suppliers'],
  CHEMIST: ['Paracetamol', 'Expired', 'Wastage', 'Expenses', 'Unpaid', 'Supplier'],
  GUEST_HOUSE: ['Room', 'Booking', 'Wastage', 'Salary', 'Unpaid', 'Repairs'],
  RESTAURANT: ['Food', 'Drinks', 'Wastage', 'Salary', 'Unpaid', 'Repairs'],
  SCHOOL: ['Fees', 'Class', 'Salary', 'Wastage', 'Unpaid', 'Expenses'],
  ISP: ['Plan', 'Subscriber', 'Router', 'Salary', 'Wastage', 'Unpaid'],
  WHOLESALER: ['Stock', 'Wastage', 'Salary', 'Unpaid', 'Expenses', 'Delivery'],
};

const QUESTIONS: Record<string, string[]> = {
  DUKA: [
    'Where is my money leaking?',
    'Which products earn the most?',
    'What did I spend on stock this month?',
    'How is my profit this month?',
  ],
  MINI_MART: [
    'Where is my money leaking?',
    'Which products earn the most?',
    'What did I spend on stock this month?',
    'How is my profit this month?',
  ],
  RETAIL: [
    'Where is my money leaking?',
    'Which products earn the most?',
    'What are my biggest expenses?',
    'How is my profit this month?',
  ],
  CHEMIST: [
    'Where is my money leaking?',
    'Which medicines earn the most?',
    'What is expiring and costing me money?',
    'How is my profit this month?',
  ],
  GUEST_HOUSE: [
    'Where is my money leaking?',
    'Which room earns the most?',
    'What are my biggest expenses?',
    'How is my profit this month?',
  ],
  RESTAURANT: [
    'Where is my money leaking?',
    'Which dishes earn the most?',
    'What are my biggest expenses?',
    'How is my profit this month?',
  ],
  SCHOOL: [
    'Where is my money leaking?',
    'Which classes bring in the most fees?',
    'Who are my biggest fee defaulters?',
    'How is my profit this month?',
  ],
  ISP: [
    'Where is my money leaking?',
    'Which plan earns the most?',
    'Who owes me the most?',
    'How is my profit this month?',
  ],
  WHOLESALER: [
    'Where is my money leaking?',
    'Which products earn the most?',
    'What did I spend on stock this month?',
    'How is my profit this month?',
  ],
};

function keyOf(businessType?: string | null): string {
  return (businessType ?? '').toUpperCase();
}

export function financeExamplesFor(businessType?: string | null): string[] {
  return EXAMPLES[keyOf(businessType)] ?? DEFAULT_EXAMPLES;
}

export function financeQuestionsFor(businessType?: string | null): string[] {
  return QUESTIONS[keyOf(businessType)] ?? DEFAULT_QUESTIONS;
}
