/*
 * What the support pages know: the help questions, what Bitco AI can answer by itself and how it
 * picks an answer. The same lists and rules as the Android app (BitcoKnowledge.kt, SupportFaqs.kt).
 */
(function (root) {
  'use strict';
  /* data:start */
  var FAQS = [
    {"section": "Account & Verification", "question": "How do I create a Bitcovex account?", "answer": "Tap Sign Up, enter your email, type the 6-digit code we send you, then set a password of at least 8 characters."},
    {"section": "Account & Verification", "question": "I can't log in. What should I check?", "answer": "Check that the email and password are correct. If you have forgotten your password, reset it with the code sent to your email."},
    {"section": "Account & Verification", "question": "How do I verify my identity?", "answer": "Open Identity Verification, submit the details and documents it asks for, and check the status on the same page."},
    {"section": "Security", "question": "Will support ask for my password or codes?", "answer": "No. Never share your password or any verification code with anyone, including someone who says they are from Bitcovex."},
    {"section": "Security", "question": "How do I stay safe in a P2P trade?", "answer": "Use only the payment details shown on your order, and keep the chat inside the order. If you are selling, check your own bank or UPI app before you release. A screenshot is not proof of payment."},
    {"section": "Deposits & Withdrawals", "question": "When will my deposit appear?", "answer": "A deposit is added after our team confirms it. Send only the coin on the network shown for the deposit address, and check the status in your Wallet history."},
    {"section": "Deposits & Withdrawals", "question": "Why is my withdrawal pending?", "answer": "Withdrawals are reviewed before they are sent. Check the status in your Wallet history."},
    {"section": "Deposits & Withdrawals", "question": "Why can't I withdraw right now?", "answer": "A new withdrawal is blocked while you have an active or disputed P2P order. Complete, cancel or resolve that order first."},
    {"section": "P2P Trading", "question": "Is my P2P trade protected?", "answer": "The seller's crypto is locked in escrow while the order is open. It is released when the seller confirms your payment, or after our team decides an appeal."},
    {"section": "P2P Trading", "question": "What if there is a problem with an order?", "answer": "Open the order from My Orders and file an appeal. If you have already paid, do not cancel unless you have received a refund."},
    {"section": "P2P Trading", "question": "How do I post my own ad?", "answer": "Apply through the P2P Advertiser Program. The page lists the security deposit and the other requirements."}
  ];

  // A topic matches when the question has at least one phrase from every one of its groups; English and Hinglish.
  // More particular topics come first: on equal strength the earlier one wins.
  var TOPICS = [
    {"id": "wrong_network", "groups": [["network", "chain", "trc20", "bep20", "erc20", "polygon", "solana"], ["wrong", "galat", "mistake"]], "answer": "<b>Sending on the wrong network is serious</b> and the funds may not be recoverable. Contact our team quickly with the TxID, the amount, both addresses and both networks.", "offerAgent": true, "account": false},
    {"id": "kyc_rejected", "groups": [["kyc", "identity", "verification", "verify", "document"], ["reject", "rejected", "failed", "not accepted", "cancel ho", "fail"]], "answer": "Common reasons for a rejected verification:\n\n• Blurry or dark photo\n• Corners of the document cut off\n• Glare on the card\n• Expired document\n• A screenshot instead of a photo\n\nTake clear photos and submit again from <b>Identity Verification</b>.", "offerAgent": false, "account": false},
    {"id": "kyc_documents", "groups": [["kyc", "identity", "verification", "verify"], ["which document", "documents", "konsa", "kaunsa", "aadhaar", "aadhar", "pan card", "passport", "licen"]], "answer": "On the Identity Verification page you choose your document type. The choices include <b>Aadhaar card, PAN card, passport, driver's license and voter card</b>. Use a clear, valid, original document.", "offerAgent": false, "account": false},
    {"id": "kyc_status", "groups": [["kyc", "identity", "verification", "verify"], ["status", "pending", "review", "kab", "how long", "kitna time", "approve", "hua kya"]], "answer": "", "offerAgent": false, "account": true},
    {"id": "kyc_how", "groups": [["kyc", "identity", "verification", "verify"], ["how", "kaise", "kese", "steps", "process", "tarika", "submit", "karu", "karna", "complete", "do my"]], "answer": "To verify your identity:\n\n1. Open <b>Identity Verification</b> from your profile\n2. Enter your details exactly as on your document\n3. Upload clear photos of the document\n4. Submit and check the status on the same page", "offerAgent": false, "account": false},
    {"id": "deposit_status", "groups": [["deposit", "depozit", "jama", "add fund", "add money", "fund add"], ["status", "check my"]], "answer": "", "offerAgent": false, "account": true},
    {"id": "deposit_missing", "groups": [["deposit", "depozit", "jama", "add fund", "add money", "fund add", "paisa", "paise", "usdt", "coin", "fund"], ["not received", "not credited", "not showing", "not arrived", "missing", "nahi aaya", "nhi aaya", "nahi mila", "nhi mila", "nahi aya", "nhi aya", "nahi dikh", "add nahi", "add nhi", "pending", "stuck", "delay", "late"]], "answer": "If a deposit is not showing, check these:\n\n1. The transaction is confirmed on the blockchain explorer\n2. You used the <b>correct network and address</b>\n3. You submitted the deposit with its <b>TxID</b> on the Deposit page\n\nA deposit is added after our team confirms it. If all of this is done, send the TxID to our team.", "offerAgent": true, "account": false},
    {"id": "deposit_how", "groups": [["deposit", "depozit", "jama", "add fund", "add money", "fund add"], ["how", "kaise", "kese", "steps", "process", "tarika"]], "answer": "To deposit crypto:\n\n1. Open <b>Deposit</b>, choose the coin and the network\n2. Copy the address shown, or scan its QR code\n3. Send only that coin on that network\n4. Submit the amount with the TxID or a screenshot\n\nThe balance is added after our team confirms it.", "offerAgent": false, "account": false},
    {"id": "withdraw_cancel", "groups": [["withdraw", "withdrawal", "widraw", "withdrawl", "nikal", "nikasi"], ["cancel", "stop", "rok"]], "answer": "The website has no button to cancel a withdrawal. If you need one stopped, contact our team quickly with the amount, network and time.", "offerAgent": true, "account": false},
    {"id": "withdraw_blocked", "groups": [["withdraw", "withdrawal", "widraw", "withdrawl", "nikal", "nikasi"], ["can't", "cant", "cannot", "unable", "not able", "nahi ho", "nhi ho", "blocked", "disabled", "error", "fail"]], "answer": "If you cannot withdraw, check:\n\n• Your <b>identity verification</b> is complete\n• You have no active or disputed P2P order\n• Your balance covers the amount and the network fee\n• The address matches the network you picked", "offerAgent": true, "account": false},
    {"id": "withdraw_pending", "groups": [["withdraw", "withdrawal", "widraw", "withdrawl", "nikal", "nikasi"], ["not received", "not credited", "not showing", "not arrived", "missing", "nahi aaya", "nhi aaya", "nahi mila", "nhi mila", "nahi aya", "nhi aya", "nahi dikh", "add nahi", "add nhi", "pending", "stuck", "delay", "late", "kab", "how long", "kitna time", "status"]], "answer": "Withdrawals are <b>reviewed before they are sent</b>, so one can stay pending for a while. Check its status in your Wallet history. If it has waited long, send our team the amount, network and time.", "offerAgent": true, "account": false},
    {"id": "fees", "groups": [["fee", "fees", "charge", "charges", "commission", "kitna katega"]], "answer": "The network fee is shown on the withdrawal screen <b>before you confirm</b>, and each P2P order shows its fee on the order page.", "offerAgent": false, "account": false},
    {"id": "withdraw_how", "groups": [["withdraw", "withdrawal", "widraw", "withdrawl", "nikal", "nikasi"], ["how", "kaise", "kese", "steps", "process", "tarika"]], "answer": "To withdraw:\n\n1. Complete identity verification\n2. Open <b>Withdraw</b>, pick the coin and network\n3. Paste your address and check it carefully\n4. Enter the amount, review the fee and confirm\n\nOur team reviews it before it is sent.", "offerAgent": false, "account": false},
    {"id": "buyer_not_paid", "groups": [["buyer"], ["paid", "payment", "not received", "nahi mila", "nhi mila", "fake", "screenshot"]], "answer": "If you are selling and the money has not arrived, <b>do not release</b>. Check your own bank or UPI statement, not messages or screenshots. Then open an <b>appeal</b> on the order.", "offerAgent": true, "account": false},
    {"id": "not_releasing", "groups": [["release", "releasing", "released", "usdt nahi", "crypto nahi", "coin nahi"], ["seller", "order", "paid", "payment", "p2p", "nahi", "nhi", "not"]], "answer": "If you have paid and the seller has not released:\n\n1. Make sure the money has fully left your account\n2. Mark the order <b>paid</b> and attach the proof\n3. Open an <b>appeal</b> on the order\n\nDo not cancel an order after paying.", "offerAgent": true, "account": false},
    {"id": "paid_stuck", "groups": [["paid", "payment kar", "payment done", "paise bhej", "paisa bhej"], ["stuck", "pending", "nahi mila", "nhi mila", "not received", "ruka", "atka"]], "answer": "Your order is not finished until the seller releases. Mark it <b>paid</b>, attach the payment proof and open an <b>appeal</b> if there is no release. Do not cancel.", "offerAgent": true, "account": false},
    {"id": "order_cancel", "groups": [["cancel"], ["order", "p2p", "trade"]], "answer": "You can cancel from the order page <b>only if you have not paid</b>. If you already paid, do not cancel unless the money has come back to you; open an appeal instead.", "offerAgent": false, "account": false},
    {"id": "appeal", "groups": [["appeal", "dispute", "complaint", "shikayat"]], "answer": "To appeal a P2P order:\n\n1. Open the order from <b>My Orders</b>\n2. Choose <b>File an appeal</b> and the reason\n3. Explain what happened and keep your proof ready\n\nOur team reviews it, and your support chat opens with the order ID.", "offerAgent": false, "account": false},
    {"id": "order_time", "groups": [["time limit", "timer", "expire", "expired", "minute", "kitni der", "how much time"], ["order", "payment", "pay"]], "answer": "Each ad shows its own <b>payment time</b> before you place the order. Pay within it and mark the order paid.", "offerAgent": false, "account": false},
    {"id": "payment_method", "groups": [["payment method", "upi", "bank account", "paytm", "phonepe", "google pay", "imps"], ["how", "kaise", "kese", "steps", "process", "tarika", "add", "change", "remove", "jod", "badal"]], "answer": "Open <b>P2P → Profile → Payment Methods</b> to add or change a method. Identity verification is needed first. Use only accounts in your own name.", "offerAgent": false, "account": false},
    {"id": "post_ad", "groups": [["post ad", "create ad", "my ad", "advertiser", "merchant", "ad kaise", "ad lagana"]], "answer": "To post your own ad, apply through the <b>P2P Advertiser Program</b>. It needs identity verification and a security deposit of <b>200 USDT</b> that stays locked.", "offerAgent": false, "account": false},
    {"id": "buy_p2p", "groups": [["buy", "kharid", "purchase"], ["how", "kaise", "kese", "steps", "process", "tarika", "usdt", "p2p", "crypto"]], "answer": "To buy USDT with INR:\n\n1. Open <b>P2P → Buy</b> and pick an ad\n2. Enter the amount and place the order\n3. Pay the seller using only the details on the order\n4. Mark it paid and wait for release", "offerAgent": false, "account": false},
    {"id": "sell_p2p", "groups": [["sell", "bech"], ["how", "kaise", "kese", "steps", "process", "tarika", "usdt", "p2p", "crypto"]], "answer": "To sell USDT:\n\n1. Open <b>P2P → Sell</b> and pick an ad\n2. Place the order; your USDT is held in escrow\n3. Check the money in <b>your own</b> bank or UPI app\n4. Release only after it has arrived", "offerAgent": false, "account": false},
    {"id": "escrow", "groups": [["escrow", "safe", "protected", "surakshit", "secure trade"], ["p2p", "trade", "order", "escrow", "usdt"]], "answer": "The seller's USDT is <b>locked in escrow</b> while an order is open. It is released when the seller confirms your payment, or after our team decides an appeal.", "offerAgent": false, "account": false},
    {"id": "otp", "groups": [["otp", "code"], ["not", "nahi", "nhi", "receive", "mila", "aaya", "aya", "resend", "wrong", "invalid"]], "answer": "If the code does not arrive or is rejected:\n\n• Check spam or junk mail\n• Wait a few minutes, then ask for a new one\n• Use only the <b>newest</b> code", "offerAgent": false, "account": false},
    {"id": "password", "groups": [["password", "pasword", "passward"], ["forgot", "reset", "change", "bhool", "bhul", "badal", "new"]], "answer": "To reset your password:\n\n1. On the login page tap <b>Forgot password</b>\n2. Enter your email\n3. Type the code sent to you\n4. Set a new password of at least 8 characters", "offerAgent": false, "account": false},
    {"id": "login", "groups": [["login", "log in", "sign in"], ["can't", "cant", "cannot", "unable", "nahi", "nhi", "problem", "issue", "fail", "locked", "error"]], "answer": "If you cannot log in, check the email and password, wait a few minutes, then try again. You can reset your password with <b>Forgot password</b>.", "offerAgent": true, "account": false},
    {"id": "signup", "groups": [["sign up", "signup", "register", "account", "khata"], ["create", "open", "new", "banana", "banaye", "kaise bana", "sign up", "signup", "register"]], "answer": "To create an account, tap <b>Sign Up</b>, enter your email, type the 6-digit code we send, then set a password of at least 8 characters.", "offerAgent": false, "account": false},
    {"id": "change_contact", "groups": [["email", "phone", "mobile", "number"], ["change", "update", "badal", "replace"]], "answer": "Changing your email or phone number is not available on your own. Our team can guide you.", "offerAgent": true, "account": false},
    {"id": "delete_account", "groups": [["delete", "close", "band", "remove"], ["account", "khata"]], "answer": "To close your account, please speak to our team so your balance and open orders can be checked first.", "offerAgent": true, "account": false},
    {"id": "balance", "groups": [["balance", "wallet"], ["zero", "not showing", "wrong", "missing", "nahi dikh", "nhi dikh", "galat", "gayab"]], "answer": "Refresh your Assets page and check the Wallet history. If the balance still looks wrong, tell our team the coin, amount and time.", "offerAgent": true, "account": false},
    {"id": "support_secret", "groups": [["password", "otp", "code"], ["support", "agent", "ask", "share", "bata", "maang"]], "answer": "<b>Support never asks for your password or any code.</b> Do not share them with anyone, including someone who says they are from Bitcovex.", "offerAgent": false, "account": false},
    {"id": "thanks", "groups": [["thank", "thanks", "thx", "dhanyavad", "shukriya"]], "answer": "You are welcome! Is there anything else I can help with?", "offerAgent": false, "account": false}
  ];
  /* data:end */

  /* ---------- matching a question ---------- */
  function normal(text) { return ' ' + String(text).toLowerCase().replace(/[^a-z0-9' ]+/g, ' ').replace(/\s+/g, ' ').trim() + ' '; }
  // whole words, or the start of one ("withdraw" also finds "withdrawals"); short words must match exactly
  function has(text, phrase) { return text.indexOf(phrase.length <= 3 ? ' ' + phrase + ' ' : ' ' + phrase) >= 0; }
  // the topic the question fits best, or null when none fits
  function matchTopic(question) {
    var text = normal(question), best = null;
    TOPICS.forEach(function (t) {
      var fits = t.groups.every(function (group) { return group.some(function (phrase) { return has(text, phrase); }); });
      if (fits && (!best || t.groups.length > best.groups.length)) best = t;
    });
    return best;
  }

  var SMALL = ('the and how what why can does with for you your please about from this that have has not sir hello hlo hai kya ' +
    'mera meri mere nahi nhi raha rha kar kro plz help was are its but when will').split(' ');
  function unique(list) { return list.filter(function (w, i) { return list.indexOf(w) === i; }); }
  // the telling words of a question, used to recognise one asked before
  function tellingWords(text) {
    return unique(normal(text).trim().split(' ').filter(function (w) { return w.length > 2 && SMALL.indexOf(w) < 0; }));
  }
  function common(a, b) { return a.filter(function (w) { return b.indexOf(w) >= 0; }).length; }
  // true when two questions are about the same thing: most of their telling words agree
  function sameQuestion(first, second) {
    var a = tellingWords(first), b = tellingWords(second);
    if (a.length < 2 || b.length < 2) return false;
    var shared = common(a, b);
    return shared >= 2 && shared / unique(a.concat(b)).length >= 0.5;
  }

  // replies that say nothing about the matter are not worth repeating
  var EMPTY_REPLY = /reviewing|will respond|shortly|thank you for contacting|please wait|hold on|one moment|how (can|may) (i|we) (help|assist)|describe|closing (this|the) chat|checking/i;
  function worthRemembering(reply) { return String(reply).trim().length >= 30 && !EMPTY_REPLY.test(reply); }

  // the answer the admin taught that fits: the same question wins, then one of its keywords (the longest),
  // then most of its telling words
  function matchTaught(question, taught) {
    var text = normal(question), words = tellingWords(question), best = null, bestScore = 0;
    (taught || []).forEach(function (t) {
      var keyword = 0;
      (t.keywords || []).forEach(function (k) {
        var n = normal(k);
        if (n.trim() && text.indexOf(n.replace(/\s+$/, '')) >= 0) keyword = Math.max(keyword, n.length);
      });
      var own = tellingWords(t.question), shared = common(own, words);
      var score = normal(t.question) === text ? 1000 : keyword ? 100 + keyword : shared >= 2 && shared / own.length >= 0.6 ? shared / own.length : 0;
      if (score > bestScore) { best = t; bestScore = score; }
    });
    return best;
  }

  var COMMON = 'the and how what why can does with for you your should please about from this that have not'.split(' ');
  // the help question that shares the most telling words with what was asked; two are needed to count
  function closestFaq(asked) {
    var words = unique(String(asked).toLowerCase().split(/[^a-z0-9]+/).filter(function (w) { return w.length > 2 && COMMON.indexOf(w) < 0; }));
    var best = null, bestCount = 1;
    FAQS.forEach(function (f) {
      var q = f.question.toLowerCase();
      var count = words.filter(function (w) { return q.indexOf(w) >= 0; }).length;
      if (count > bestCount) { best = f; bestCount = count; }
    });
    return best;
  }

  /*
   * What Bitco AI does with a question. memory: the team's earlier replies to this account;
   * askedWhichDeposit: whether the last answer asked which kind of deposit is meant.
   * Returns { kind: 'text' | 'agent' | 'past' | 'deposits' | 'identity', text, offerAgent, askDeposit, past }.
   */
  function decide(question, context) {
    var asked = String(question).toLowerCase();
    var say = function (text, offerAgent) { return { kind: 'text', text: text, offerAgent: !!offerAgent }; };
    if (context.askedWhichDeposit) {
      if (asked.indexOf('p2p') >= 0) return say("In a P2P order the seller's USDT is held in escrow. It is released to you after the seller confirms your payment, or after our team decides an appeal.");
      if (/chain|wallet|exchange|network|trc|bep|erc/.test(asked)) return say('An on-chain deposit is added <b>after our team confirms it</b>. Send only the coin on the network shown for the deposit address, submit the deposit with its TxID, and check the status in your Wallet history.');
    }
    if (/live agent|\bagent\b|human|customer care/.test(asked) && asked.indexOf('password') < 0 && asked.indexOf('otp') < 0) return { kind: 'agent' };
    if (/scam|fraud|stolen|hack|cheat|dhokha/.test(asked)) return say('<b>Act now:</b> do not release crypto or send any more money, change your password, and tell our team what happened with the order ID and proof. If money was lost, also report it to your bank and to the cyber crime helpline <b>1930</b>.', true);
    // what the admin has taught comes first: it is the current word for everyone
    var taught = matchTaught(question, context.taught);
    if (taught) return say(taught.answer, true);
    // the same thing asked before gets the answer the team gave then
    var past = (context.memory || []).filter(function (m) { return sameQuestion(m.q, question); }).sort(function (a, b) { return b.at - a.at; })[0];
    if (past) return { kind: 'past', past: past, offerAgent: true };
    if (asked.indexOf('deposit') >= 0 && asked.indexOf('how long') >= 0) {
      var which = say('Do you mean an on-chain USDT deposit from a wallet or exchange, or receiving USDT through P2P?');
      which.askDeposit = true;
      return which;
    }
    var exact = FAQS.filter(function (f) { return f.question.toLowerCase() === asked.trim(); })[0];
    if (exact) return say(exact.answer);
    var topic = matchTopic(question);
    if (topic) {
      if (topic.account) return { kind: topic.id === 'deposit_status' ? 'deposits' : 'identity' };
      return say(topic.answer, topic.offerAgent);
    }
    var faq = closestFaq(question);
    if (faq) return say(faq.answer);
    if (/\b(hi|hii|hello|hlo|hey|namaste)\b/.test(asked)) return say('Hello! How can I help you today?');
    return say('I am not sure about that one. You can tap a button below and our team will help you.', true);
  }

  /* ---------- the team ---------- */
  // the same names and the same pick per ticket as the app
  var AGENT_NAMES = ['Wei Lin', 'Xiao Chen', 'Li Ming', 'Zhang Wei', 'Liu Yang', 'Chen Jing', 'Wang Fang', 'Mei Ling',
    'Zhao Lei', 'Han Xiu', 'Feng Yu', 'Lin Tao', 'Jiang Hui', 'Sun Rui', 'Bai Xue'];
  function agentName(seed) {
    var hash = 0;
    for (var i = 0; i < seed.length; i++) hash = (Math.imul(hash, 31) + seed.charCodeAt(i)) >>> 0;
    return AGENT_NAMES[hash % AGENT_NAMES.length];
  }

  var SUBJECTS = [
    ['Account', ['Login or password', 'Email or phone', 'Account security']],
    ['Deposits & withdrawals', ['Deposit not received', 'Withdrawal pending', 'Wrong network']],
    ['Identity verification (KYC)', ['Verification status', 'Document rejected']],
    ['P2P', ['Dispute or appeal', 'Cannot use P2P', 'Trading', 'My advertisement']],
    ['Other', []]
  ];

  var api = { faqs: FAQS, topics: TOPICS, subjects: SUBJECTS, decide: decide, matchTopic: matchTopic, matchTaught: matchTaught,
    closestFaq: closestFaq, tellingWords: tellingWords, sameQuestion: sameQuestion, worthRemembering: worthRemembering, agentName: agentName };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.BXSupport = api;
})(this);
