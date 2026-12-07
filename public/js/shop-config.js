/* বন্ধু ইলেকট্রনিক্স এন্ড ফার্নিচার — shop identity.

   Every place the shop's name, address or contacts appear (login screen,
   navbar, printed memo) reads from here, so correcting a detail is a
   one-line edit in this file and needs no rebuild.

   Loaded before app.js; see index.html. */

const SHOP = {
  // Shown in the UI chrome (login card, navbar, tab title) and on the memo.
  name: 'বন্ধু ইলেকট্রনিক্স এন্ড ফার্নিচার',
  invoiceName: 'বন্ধু ইলেকট্রনিক্স এন্ড ফার্নিচার',

  // Printed under the name on the memo, as on the shop's paper cash memo.
  tagline: 'সম্পর্ক গড়ি বিশ্বাসে, সেবায় আপনার পাশে',

  addressLine1: 'বোর্ডমিল, কাঁঠালতলা, সফিপুর',
  addressLine2: 'কালিয়াকৈর, গাজীপুর',

  // TODO: the client has not given phone numbers yet. An empty list hides the line.
  phones: [],

  // Empty hides the line.
  email: '',

  // Printed under the totals block, one line each, exactly as written.
  // TODO: confirm with the client whether the memo needs any terms.
  terms: [],
};

window.SHOP = SHOP;
