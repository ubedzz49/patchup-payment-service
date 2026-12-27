// v7 messages about someone else paying, in the case's language (English when unknown)
export const SITE_LANGUAGES = ["en", "hi", "ur", "ta", "te", "ml"] as const;
type SiteLang = (typeof SITE_LANGUAGES)[number];
const siteLang = (l?: string | null): SiteLang => ((SITE_LANGUAGES as readonly string[]).includes(l ?? "") ? (l as SiteLang) : "en");

const T = {
  sponsor_ask: {
    en: "Patch Up: {owner} would be grateful for your help with \"{case}\", guided family sittings with a trained expert. You can pay for sittings here, and see nothing private: {link}",
    hi: "Patch Up: {owner} \"{case}\" में आपकी मदद के लिए आभारी होंगे। ये प्रशिक्षित विशेषज्ञ के साथ पारिवारिक बैठकें हैं। आप यहाँ बैठकों का भुगतान कर सकते हैं, कोई निजी बात नहीं दिखेगी: {link}",
    ur: "Patch Up: {owner} \"{case}\" میں آپ کی مدد کے شکر گزار ہوں گے۔ یہ تربیت یافتہ ماہر کے ساتھ خاندانی نشستیں ہیں۔ آپ یہاں نشستوں کی ادائیگی کر سکتے ہیں، کوئی نجی بات نظر نہیں آئے گی: {link}",
    ta: "Patch Up: \"{case}\" என்ற பயிற்சி பெற்ற நிபுணருடனான குடும்ப அமர்வுகளுக்கு உங்கள் உதவியை {owner} நன்றியுடன் எதிர்பார்க்கிறார். இங்கே அமர்வுகளுக்குச் செலுத்தலாம்; தனிப்பட்ட எதுவும் தெரியாது: {link}",
    te: "Patch Up: \"{case}\" అనే శిక్షణ పొందిన నిపుణులతో కుటుంబ సమావేశాలకు మీ సహాయానికి {owner} కృతజ్ఞులై ఉంటారు. ఇక్కడ సమావేశాలకు చెల్లించవచ్చు; వ్యక్తిగతమైనదేదీ కనిపించదు: {link}",
    ml: "Patch Up: \"{case}\" എന്ന, പരിശീലനം ലഭിച്ച വിദഗ്ധനോടൊപ്പമുള്ള കുടുംബ സിറ്റിങ്ങുകൾക്ക് നിങ്ങളുടെ സഹായം {owner} നന്ദിയോടെ പ്രതീക്ഷിക്കുന്നു. ഇവിടെ പണമടയ്ക്കാം; സ്വകാര്യമായതൊന്നും കാണില്ല: {link}",
  },
  sponsor_refund: {
    en: "Patch Up: \"{case}\" has closed. {amount} you paid ahead wasn't needed and is on its way back to you. Thank you for helping.",
    hi: "Patch Up: \"{case}\" बंद हो गया है। आपने जो {amount} पहले दिए थे, उनकी ज़रूरत नहीं पड़ी और वे आपको लौटाए जा रहे हैं। मदद के लिए शुक्रिया।",
    ur: "Patch Up: \"{case}\" بند ہو گیا ہے۔ آپ نے جو {amount} پہلے دیے تھے، ان کی ضرورت نہیں پڑی اور وہ آپ کو واپس کیے جا رہے ہیں۔ مدد کا شکریہ۔",
    ta: "Patch Up: \"{case}\" நிறைவடைந்தது. நீங்கள் முன்கூட்டியே செலுத்திய {amount} தேவைப்படவில்லை, அது உங்களுக்குத் திருப்பி அனுப்பப்படுகிறது. உதவியதற்கு நன்றி.",
    te: "Patch Up: \"{case}\" ముగిసింది. మీరు ముందుగా చెల్లించిన {amount} అవసరం పడలేదు, అది మీకు తిరిగి వస్తోంది. సహాయానికి ధన్యవాదాలు.",
    ml: "Patch Up: \"{case}\" അവസാനിച്ചു. നിങ്ങൾ മുൻകൂട്ടി അടച്ച {amount} ആവശ്യം വന്നില്ല, അത് തിരികെ അയയ്ക്കുന്നു. സഹായിച്ചതിന് നന്ദി.",
  },
  gift_received: {
    en: "Patch Up: {giver} has gifted you {amount} for guided family sittings with a psychologist or a scholar of your faith. It is used automatically when you start a case: {link}",
    hi: "Patch Up: {giver} ने आपको मनोवैज्ञानिक या आपके धर्म के विद्वान के साथ पारिवारिक बैठकों के लिए {amount} का तोहफ़ा दिया है। केस शुरू करते ही यह अपने आप इस्तेमाल होगा: {link}",
    ur: "Patch Up: {giver} نے آپ کو ماہرِ نفسیات یا آپ کے مذہب کے عالم کے ساتھ خاندانی نشستوں کے لیے {amount} کا تحفہ دیا ہے۔ کیس شروع کرتے ہی یہ خود استعمال ہوگا: {link}",
    ta: "Patch Up: உளவியலாளர் அல்லது உங்கள் மத அறிஞருடன் குடும்ப அமர்வுகளுக்காக {giver} உங்களுக்கு {amount} பரிசளித்துள்ளார். வழக்கைத் தொடங்கியதும் தானாகப் பயன்படும்: {link}",
    te: "Patch Up: మనస్తత్వవేత్త లేదా మీ మత పండితుడితో కుటుంబ సమావేశాల కోసం {giver} మీకు {amount} బహుమతిగా ఇచ్చారు. కేసు ప్రారంభించగానే ఇది ఆటోమేటిక్‌గా వాడబడుతుంది: {link}",
    ml: "Patch Up: മനഃശാസ്ത്രജ്ഞനോ നിങ്ങളുടെ വിശ്വാസത്തിലെ പണ്ഡിതനോ ഒപ്പമുള്ള കുടുംബ സിറ്റിങ്ങുകൾക്കായി {giver} നിങ്ങൾക്ക് {amount} സമ്മാനിച്ചു. കേസ് തുടങ്ങുമ്പോൾ ഇത് സ്വയം ഉപയോഗിക്കും: {link}",
  },
  paid_t: { en: "{name} paid for a sitting", hi: "{name} ने एक बैठक का भुगतान किया", ur: "{name} نے ایک نشست کی ادائیگی کی", ta: "{name} ஒரு அமர்வுக்குச் செலுத்தினார்", te: "{name} ఒక సమావేశానికి చెల్లించారు", ml: "{name} ഒരു സിറ്റിങ്ങിന് പണമടച്ചു" },
  ahead_t: { en: "{name} paid {amount} ahead", hi: "{name} ने {amount} पहले से दे दिए", ur: "{name} نے {amount} پیشگی دے دیے", ta: "{name} {amount} முன்கூட்டியே செலுத்தினார்", te: "{name} {amount} ముందుగా చెల్లించారు", ml: "{name} {amount} മുൻകൂട്ടി അടച്ചു" },
  ahead_b: { en: "Sittings are paid from it automatically when it covers them.", hi: "जब यह पूरी बैठक के लिए काफ़ी हो, बैठकें इसी से अपने आप भुगतान होंगी।", ur: "جب یہ پوری نشست کے لیے کافی ہو، نشستیں اسی سے خود ادا ہوں گی۔", ta: "ஒரு அமர்வை முழுமையாக ஈடுகட்டும்போது தானாக அதிலிருந்து செலுத்தப்படும்.", te: "పూర్తి సమావేశానికి సరిపోయినప్పుడు దాని నుంచి ఆటోమేటిక్‌గా చెల్లించబడుతుంది.", ml: "ഒരു സിറ്റിങ്ങിന് മുഴുവൻ തികയുമ്പോൾ അതിൽ നിന്ന് സ്വയം അടയ്ക്കും." },
} satisfies Record<string, Record<SiteLang, string>>;

export function msg(lang: string | null | undefined, key: keyof typeof T, vars: Record<string, string | number> = {}): string {
  return T[key][siteLang(lang)].replace(/\{(\w+)\}/g, (_, k: string) => (k in vars ? String(vars[k]) : `{${k}}`));
}

export const inr = (paise: number) => `₹${(paise / 100).toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;
