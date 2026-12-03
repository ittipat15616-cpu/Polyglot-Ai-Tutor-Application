import type {
  DuoDifficulty,
  DuoInteractionMode,
  DuoScenarioConfig,
  DuoVoiceName,
} from './duoScenarios';

export interface DuoCategoryInfo {
  id: string;
  labelTh: string;
}

export const DUO_CATEGORIES: DuoCategoryInfo[] = [
  { id: 'all', labelTh: 'ทั้งหมด (100)' },
  { id: 'daily', labelTh: 'ชีวิตประจำวัน & คาเฟ่' },
  { id: 'career', labelTh: 'การงาน & สัมภาษณ์' },
  { id: 'travel', labelTh: 'ท่องเที่ยว & โรงแรม' },
  { id: 'food', labelTh: 'อาหาร & ช้อปปิ้ง' },
  { id: 'debate', labelTh: 'ดีเบต & มุมมอง' },
  { id: 'tech', labelTh: 'เทคโนโลยี & AI' },
  { id: 'business', labelTh: 'ธุรกิจ & การเจรจา' },
  { id: 'health', labelTh: 'สุขภาพ & ไลฟ์สไตล์' },
  { id: 'social', labelTh: 'ครอบครัว & ความสัมพันธ์' },
  { id: 'culture', labelTh: 'พอดแคสต์ & บันเทิง' },
];

type RawSeed = [
  catId: string,
  titleTh: string,
  summaryTh: string,
  difficulty: DuoDifficulty,
  topic: string,
  openingContext: string,
  aName: string,
  aRole: string,
  aVoice: DuoVoiceName,
  bName: string,
  bRole: string,
  bVoice: DuoVoiceName,
  mode?: DuoInteractionMode
];

const CAT_LABEL_MAP: Record<string, string> = Object.fromEntries(
  DUO_CATEGORIES.map((c) => [c.id, c.labelTh])
);

const EN_SEEDS: RawSeed[] = [
  // 1. daily (10)
  ['daily', 'นัดเม้าท์คาเฟ่หลังเลิกงาน', 'เพื่อนสนิทอัปเดตเรื่องงานและแผนวันหยุดสุดชิล', 'A2-B1', 'Catching up over iced lattes about a hectic week and weekend plans', 'Chloe sits down at a cozy coffee shop and notices Liam looks exhausted.', 'Chloe', 'Marketing Designer', 'Kore', 'Liam', 'Software Developer', 'Puck'],
  ['daily', 'แชร์ค่าเช่าบ้านกับรูมเมตใหม่', 'ตกลงกติกาทำความสะอาด ค่าไฟ และเวลาใช้ห้องครัว', 'A2-B1', 'Setting fair house rules and chores with a new apartment roommate', 'Hannah and Alex just finished unpacking boxes in their shared living room.', 'Hannah', 'Grad Student', 'Zephyr', 'Alex', 'Junior Analyst', 'Charon'],
  ['daily', 'เลือกซื้อโน้ตบุ๊กเครื่องใหม่', 'เพื่อนสายเทคช่วยเพื่อนเลือกคอมให้ตรงงบและการใช้งาน', 'A2-B1', 'Choosing between a lightweight laptop and a powerhouse workstation on a budget', 'Maya asks Ben for advice before buying a new laptop this weekend.', 'Maya', 'Freelance Writer', 'Kore', 'Ben', 'Tech Enthusiast', 'Fenrir'],
  ['daily', 'เล่าเรื่องฝันแปลกเมื่อคืน', 'ชวนคุยเรื่องความฝันฮาๆ และนิสัยการนอนดึก', 'A2-B1', 'Sharing a bizarre dream from last night and joking about late-night habits', 'Grace tells Noah she dreamed she missed a flight wearing pajamas.', 'Grace', 'Illustrator', 'Zephyr', 'Noah', 'Barista', 'Puck'],
  ['daily', 'จัดตารางออกกำลังกายคู่กัน', 'ชวนเพื่อนไปฟิตเนสตอนเช้าแต่เพื่อนติดเตียงสุดๆ', 'A2-B1', 'Convincing a sleepy friend to join a 6 AM gym routine together', 'Zoe is pumped about morning workouts while Ryan refuses to wake up early.', 'Zoe', 'Fitness Buff', 'Kore', 'Ryan', 'Night Owl', 'Puck'],
  ['daily', 'พาสุนัขไปเดินเล่นที่สวนสาธารณะ', 'เจ้าของน้องหมาสองคนคุยกันเรื่องวิธีฝึกสัตว์เลี้ยง', 'A2-B1', 'Two dog owners chatting at a sunny park about pet training and funny habits', 'Claire’s golden retriever just tried to steal Sam’s tennis ball.', 'Claire', 'Dog Owner', 'Zephyr', 'Sam', 'Vet Assistant', 'Charon'],
  ['daily', 'รีวิวของที่เพิ่งกดสั่งออนไลน์', 'คุยเรื่องช้อปปิ้งออนไลน์ช่วงโปรโมชันและของที่ไม่ตรงปก', 'A2-B1', 'Laughing about impulse online shopping deals and funny delivery surprises', 'Tessa just unboxed a giant desk lamp that looked tiny in the product photo.', 'Tessa', 'Online Shopper', 'Kore', 'Owen', 'Minimalist Friend', 'Fenrir'],
  ['daily', 'ย้ายบ้านเข้าคอนโดใหม่', 'ขอแรงเพื่อนช่วยจัดห้องและแนะนำร้านเฟอร์นิเจอร์คุ้มๆ', 'A2-B1', 'Decorating a small studio apartment on a tight budget', 'Leo invites Mia over to see his new empty apartment and plan the layout.', 'Leo', 'New Tenant', 'Puck', 'Mia', 'Interior Hobbyist', 'Zephyr'],
  ['daily', 'ติดฝนหน้าห้างระหว่างรอกลับบ้าน', 'ชวนคุยเรื่องสภาพอากาศ รถติด และร้านอร่อยแถวนี้', 'A2-B1', 'Waiting out a sudden heavy rainstorm outside a shopping mall', 'Ella and Jake are stuck under the awning watching traffic crawl by.', 'Ella', 'Office Commuter', 'Kore', 'Jake', 'Photographer', 'Charon'],
  ['daily', 'ตั้งเป้าหมายเก็บเงินปีนี้', 'แชร์เทคนิคออมเงินและลดค่ากาแฟรายวันแบบไม่ทรมาน', 'B1-B2', 'Swapping realistic saving tips and tracking monthly spending without feeling miserable', 'Nora wants to build an emergency fund and asks Daniel how he budgets.', 'Nora', 'Young Professional', 'Zephyr', 'Daniel', 'Finance Nerd', 'Fenrir'],

  // 2. career (10)
  ['career', 'จำลองสัมภาษณ์งานมืออาชีพ', 'ดูตัวอย่างการถาม-ตอบคำถามหินๆ ระหว่าง HR กับผู้สมัคร', 'B1-B2', 'Final-round job interview for a Regional Operations Lead position', 'Rachel welcomes Daniel and asks about a difficult challenge he resolved.', 'Rachel', 'Hiring Manager', 'Zephyr', 'Daniel', 'Job Candidate', 'Charon', 'podcast'],
  ['career', 'ขอขึ้นเงินเดือนกับหัวหน้า', 'เจรจาขอปรับฐานเงินเดือนด้วยผลงานและตัวเลขชัดเจน', 'B1-B2', 'Negotiating an annual salary raise based on measurable project wins', 'Sophia scheduled a 1-on-1 review with her director to discuss compensation.', 'Sophia', 'Senior Specialist', 'Kore', 'Marcus', 'Department Director', 'Fenrir'],
  ['career', 'บรีฟงานด่วนก่อนส่งลูกค้า', 'ทีมโปรเจกต์เคลียร์เดดไลน์และแบ่งงานให้ทันพรุ่งนี้เช้า', 'B1-B2', 'Aligning on an urgent client deliverable with 24 hours left on the clock', 'Evan just got last-minute feedback from a client and calls Priya immediately.', 'Evan', 'Account Lead', 'Puck', 'Priya', 'Lead Designer', 'Zephyr'],
  ['career', 'ปรับตัววันแรกในออฟฟิศใหม่', 'รุ่นพี่ใจดีแนะนำวัฒนธรรมทีมและเคล็ดลับการทำงาน', 'A2-B1', 'Onboarding a brand-new teammate on their very first morning at the office', 'Luke shows Ivy around the workspace and shares unwritten team tips.', 'Luke', 'Team Buddy', 'Charon', 'Ivy', 'New Hire', 'Kore'],
  ['career', 'ปรึกษาเพื่อนเรื่องเปลี่ยนสายอาชีพ', 'ชั่งใจระหว่างงานประจำมั่นคงกับสายงานใหม่ที่อยากลอง', 'B1-B2', 'Weighing the pros and cons of switching careers at age 30', 'Chris feels burned out in accounting and asks Ava about pivoting into UX design.', 'Chris', 'Accountant', 'Fenrir', 'Ava', 'UX Lead', 'Zephyr'],
  ['career', 'ซ้อมพรีเซนต์งานต่อหน้าบอร์ด', 'เพื่อนร่วมงานช่วยคอมเมนต์สไลด์และจังหวะการพูด', 'B1-B2', 'Rehearsing a quarterly executive presentation and sharpening the key story', 'Oliver runs through his opening pitch while Lily gives sharp, friendly feedback.', 'Oliver', 'Product Lead', 'Charon', 'Lily', 'Strategy Coach', 'Kore'],
  ['career', 'รับมือกับเพื่อนร่วมงานที่ส่งงานช้า', 'คุยเปิดใจแก้ปัญหาคอขวดในทีมอย่างมืออาชีพ', 'B1-B2', 'Giving constructive feedback to a teammate who keeps missing handoff deadlines', 'Nina approaches Greg calmly to fix recurring project delays together.', 'Nina', 'Project Manager', 'Zephyr', 'Greg', 'Backend Engineer', 'Puck'],
  ['career', 'รับงานฟรีแลนซ์ควบคู่กับงานประจำ', 'คุยเรื่องการตั้งราคาค่าตัวและวิธีแบ่งเวลาไม่ให้พัง', 'B1-B2', 'Managing freelance side clients while protecting energy and pricing fairly', 'Max asks Tara how she sets freelance rates without underselling herself.', 'Max', 'Part-Time Designer', 'Puck', 'Tara', 'Full-Time Freelancer', 'Kore'],
  ['career', 'ขอคำแนะนำการเขียนเรซูเม่ให้ปัง', 'รีครูตเตอร์ช่วยเกลารายละเอียดประสบการณ์ให้น่าดึงดูด', 'A2-B1', 'Polishing a resume and LinkedIn profile to stand out to international recruiters', 'Sam reviews Kelly’s CV and points out how to highlight real impact.', 'Sam', 'Tech Recruiter', 'Charon', 'Kelly', 'Job Seeker', 'Zephyr'],
  ['career', 'ประกาศลาออกอย่างมืออาชีพ', 'คุยกับหัวหน้าด้วยความเคารพและวางแผนส่งมอบงานราบรื่น', 'C1', 'Delivering a respectful resignation notice and planning a smooth handover', 'Jordan tells her mentor she accepted a dream leadership role abroad.', 'Jordan', 'Marketing Lead', 'Kore', 'Victor', 'VP of Growth', 'Fenrir'],

  // 3. travel (10)
  ['travel', 'วางแผนทริปเที่ยวญี่ปุ่น (สายชิล vs สายลุย)', 'คู่เพื่อนสไตล์ต่างกันต้องตกลงแผนโตเกียว-เกียวโต', 'A2-B1', 'Planning a 5-day Japan itinerary between a strict planner and a chill traveler', 'Emma pulls out a 6 AM spreadsheet while Noah just wants street ramen.', 'Emma', 'Hyper Planner', 'Kore', 'Noah', 'Chill Foodie', 'Puck'],
  ['travel', 'แก้ปัญหาห้องพักโรงแรมหน้างาน', 'จองห้องวิวทะเลแต่ได้ห้องธรรมดา เจรจากับผู้จัดการโรงแรม', 'A2-B1', 'Resolving a hotel booking mix-up politely at the front desk', 'Grace points out her booking confirmation says ocean view, not city view.', 'Grace', 'Hotel Guest', 'Kore', 'Oliver', 'Front Desk Manager', 'Charon'],
  ['travel', 'กระเป๋าเดินทางหายที่สนามบิน', 'แจ้งเจ้าหน้าที่สายการบินติดตามกระเป๋าและขอชุดของใช้จำเป็น', 'A2-B1', 'Reporting delayed luggage at airport baggage claim and arranging hotel delivery', 'Tom’s suitcase never appeared on carousel 4 and he talks to the airline agent.', 'Tom', 'Arriving Traveler', 'Puck', 'Elena', 'Airline Agent', 'Zephyr'],
  ['travel', 'เช่ารถขับเที่ยวเองต่างเมือง', 'คุยเงื่อนไขประกันรถ ประเภทน้ำมัน และเส้นทางขับรถ', 'B1-B2', 'Renting a car for a coastal road trip and clarifying insurance coverage', 'David asks about full insurance and toll passes before picking up the keys.', 'David', 'Road Tripper', 'Fenrir', 'Sarah', 'Rental Desk Agent', 'Kore'],
  ['travel', 'หลงทางในเมืองเก่าและถามทางคนท้องถิ่น', 'ขอคำแนะนำเส้นทางรถไฟและร้านลับที่คนท้องถิ่นชอบ', 'A2-B1', 'Asking a friendly local for transit directions and hidden neighborhood gems', 'Maya realizes she took the wrong tram exit and asks a passerby for help.', 'Maya', 'Solo Traveler', 'Zephyr', 'Arthur', 'Friendly Local', 'Charon'],
  ['travel', 'เที่ยวคนเดียวครั้งแรก vs ไปกับกลุ่มเพื่อน', 'แลกเปลี่ยนประสบการณ์สนุกและเรื่องระทึกจากการเที่ยวคนเดียว', 'B1-B2', 'Comparing solo backpacking freedom with group vacation memories', 'Liam just came back from solo-traveling in Portugal and tells Chloe all about it.', 'Liam', 'Solo Backpacker', 'Puck', 'Chloe', 'Group Traveler', 'Kore'],
  ['travel', 'ไฟลต์ดีเลย์ 5 ชั่วโมงที่สนามบิน', 'คุยกับเพื่อนร่วมทางแปลกหน้าในเลานจ์สนามบิน', 'A2-B1', 'Striking up a friendly chat with a fellow passenger during a long flight delay', 'Both Alex and Sophie just heard their boarding gate was pushed back 4 hours.', 'Alex', 'Business Flyer', 'Charon', 'Sophie', 'Architect', 'Zephyr'],
  ['travel', 'ขอเลทเช็กเอาต์และฝากกระเป๋าโรงแรม', 'ต่อรองเวลาเช็กเอาต์เพิ่มและให้โรงแรมช่วยเรียกรถไปสนามบิน', 'A2-B1', 'Requesting a late checkout and airport shuttle recommendation from concierge', 'Ben has a midnight flight and hopes to keep his room until 3 PM.', 'Ben', 'Guest', 'Puck', 'Clara', 'Hotel Concierge', 'Kore'],
  ['travel', 'จัดกระเป๋าใบเดียวเที่ยว 2 สัปดาห์', 'แชร์เคล็ดลับแพ็กกระเป๋าแบบ Carry-on เท่านั้น', 'A2-B1', 'Packing light with only a carry-on backpack for a two-week multi-climate trip', 'Nina insists on bringing four pairs of shoes while Jake swears by one backpack.', 'Nina', 'Over-Packer', 'Zephyr', 'Jake', 'Minimalist Traveler', 'Fenrir'],
  ['travel', 'รีวิวประสบการณ์โฮสเทล vs โรงแรมบูทีค', 'คุยเรื่องงบเที่ยว ความปลอดภัย และบรรยากาศการพบเพื่อนใหม่', 'B1-B2', 'Debating social hostels versus quiet boutique hotels when traveling abroad', 'Lucas loves hostel pub crawls while Hannah refuses to share a bathroom.', 'Lucas', 'Budget Explorer', 'Puck', 'Hannah', 'Comfort Traveler', 'Kore'],

  // 4. food (10)
  ['food', 'สั่งอาหารร้านสเต๊กและแจ้งอาการแพ้อาหาร', 'ถามเมนูแนะนำ ระดับความสุก และส่วนผสมที่แพ้', 'A2-B1', 'Ordering steak and checking allergen ingredients at a lively bistro', 'Marco introduces tonight’s specials while Ella checks for nut-free sauces.', 'Marco', 'Bistro Server', 'Charon', 'Ella', 'Diner', 'Kore'],
  ['food', 'ต่อราคาของวินเทจในตลาดนัด', 'ลองต่อราคาเสื้อแจ็กเก็ตวินเทจแบบเป็นมิตรและขำๆ', 'A2-B1', 'Friendly bargaining over a vintage denim jacket at a weekend flea market', 'Ruby spots a rare 90s jacket and negotiates a bundle deal with the seller.', 'Ruby', 'Vintage Hunter', 'Zephyr', 'Pete', 'Stall Owner', 'Puck'],
  ['food', 'แลกสูตรทำอาหารเย็นใน 15 นาที', 'แชร์เมนูทำง่ายสำหรับคนทำงานที่ไม่ค่อยมีเวลา', 'A2-B1', 'Sharing quick 15-minute weeknight dinner recipes for busy people', 'Owen is tired of takeout and asks Mia for her easiest pasta and stir-fry tricks.', 'Owen', 'Kitchen Beginner', 'Puck', 'Mia', 'Home Cook', 'Kore'],
  ['food', 'ชิมกาแฟ Specialty กับบาริสต้า', 'คุยเรื่องเมล็ดกาแฟคั่วอ่อน คั่วเข้ม และวิธีดริปที่บ้าน', 'B1-B2', 'Exploring single-origin coffee beans and pour-over brewing with a barista', 'Theo describes fruity Ethiopian beans to Claire who usually only drinks lattes.', 'Theo', 'Head Barista', 'Charon', 'Claire', 'Coffee Curious', 'Zephyr'],
  ['food', 'เคลมสินค้ามีตำหนิที่ร้านค้า', 'ขอเปลี่ยนรองเท้าผ้าใบที่เพิ่งซื้อและขอใบเสร็จคืน', 'A2-B1', 'Exchanging a defective pair of sneakers smoothly at a retail store', 'Ryan notices the stitching came loose after one day and visits customer service.', 'Ryan', 'Customer', 'Fenrir', 'Amy', 'Store Supervisor', 'Kore'],
  ['food', 'เลือกร้านอาหารฉลองวันเกิดเพื่อน', 'ถกกันระหว่างบุฟเฟต์ปิ้งย่าง อาหารอิตาเลียน หรืออาหารไทย', 'A2-B1', 'Picking the ideal restaurant for a group of eight friends with different diets', 'Grace and Leo try to satisfy a vegan friend and a barbecue lover at the same time.', 'Grace', 'Party Organizer', 'Zephyr', 'Leo', 'Food Critic Friend', 'Puck'],
  ['food', 'อาหารสตรีตฟู้ด vs ร้านมิชลินสตาร์', 'ถกกันเรื่องความคุ้มค่าและเสน่ห์ของอาหารแต่ละสไตล์', 'B1-B2', 'Debating whether authentic street food beats expensive fine dining', 'Sam argues a $3 noodle bowl has more soul than a 10-course tasting menu.', 'Sam', 'Street Food Fan', 'Puck', 'Victoria', 'Fine Dining Lover', 'Zephyr'],
  ['food', 'วางแผนคุมอาหารและทำ Meal Prep', 'คุยเรื่องการจัดกล่องข้าวอาทิตย์ละครั้งให้ยังอร่อยไม่เบื่อ', 'A2-B1', 'Tips for prepping healthy weekday lunches without eating boring dry chicken', 'Zoe shares her marinade hacks with Chris who always gives up by Wednesday.', 'Zoe', 'Nutrition Coach', 'Kore', 'Chris', 'Busy Engineer', 'Charon'],
  ['food', 'ลองทำขนมเบเกอรี่ครั้งแรกแล้วพังฮาๆ', 'เล่าความผิดพลาดตอนอบเค้กและวิธีแก้รอบหน้า', 'A2-B1', 'Laughing about a baking disaster where salt got mixed up with sugar', 'Tessa tried baking sourdough and ended up with a loaf hard as a brick.', 'Tessa', 'Rookie Baker', 'Zephyr', 'Liam', 'Pastry Chef Friend', 'Puck'],
  ['food', 'ซื้อของฝากกลับบ้านให้ครบทุกคน', 'เลือกของฝากให้พ่อแม่ เพื่อนร่วมงาน และเจ้านายในงบจำกัด', 'A2-B1', 'Shopping for thoughtful local souvenirs for family and coworkers', 'Noah and Emma roam an artisan gift shop trying to stay under budget.', 'Noah', 'Traveler', 'Puck', 'Emma', 'Gift Expert', 'Kore'],

  // 5. debate (10)
  ['debate', 'ดีเบต: Work from Home vs เข้าออฟฟิศ', 'ถกประเด็นการทำงานยุคใหม่ด้วยเหตุผลคมๆ แบบเป็นกันเอง', 'B1-B2', 'Whether fully remote work is better than working together in a physical office', 'Maya defends remote flexibility while Marcus argues office energy accelerates growth.', 'Maya', 'Remote PM', 'Zephyr', 'Marcus', 'Creative Director', 'Fenrir'],
  ['debate', 'เช่าบ้านตลอดชีวิต vs กู้ซื้อบ้าน', 'เปรียบเทียบความคล่องตัวทางการเงินกับการมีทรัพย์สินของตัวเอง', 'B1-B2', 'Renting and investing the difference versus buying a home with a mortgage', 'Daniel breaks down opportunity costs while Sarah values stability and ownership.', 'Daniel', 'Investor', 'Charon', 'Sarah', 'Homeowner', 'Kore'],
  ['debate', 'เรียนมหาวิทยาลัยยังจำเป็นอยู่ไหม?', 'ถกเรื่องใบปริญญากับทักษะปฏิบัติจริงในตลาดแรงงานยุคใหม่', 'C1', 'Whether a traditional university degree is still worth the cost today', 'Victor defends structured academic depth while Alex champions self-taught portfolios.', 'Victor', 'Professor', 'Fenrir', 'Alex', 'Self-Taught Founder', 'Puck'],
  ['debate', 'ชีวิตเมืองใหญ่ vs ย้ายไปอยู่ต่างจังหวัด', 'แลกเปลี่ยนข้อดีข้อเสียระหว่างโอกาสในเมืองกับความสงบชานเมือง', 'B1-B2', 'Fast-paced big-city opportunities versus slow, peaceful countryside living', 'Chloe thrives on city nightlife while Ethan dreams of a quiet mountain cabin.', 'Chloe', 'City Lover', 'Kore', 'Ethan', 'Nature Seeker', 'Charon'],
  ['debate', 'โซเชียลมีเดียทำให้คนใกล้กันหรือเหงากว่าเดิม?', 'ถกผลกระทบของฟีดวิดีโอสั้นต่อความสัมพันธ์และสมาธิ', 'B1-B2', 'Whether social media connects humanity or increases loneliness and anxiety', 'Elena highlights digital communities while Owen worries about comparison traps.', 'Elena', 'Community Builder', 'Zephyr', 'Owen', 'Digital Minimalist', 'Fenrir'],
  ['debate', 'ทำงานที่รักแต่เงินน้อย vs งานเฉยๆ แต่เงินดี', 'มุมมองเรื่อง Passion กับความมั่นคงทางการเงิน', 'B1-B2', 'Pursuing a low-paying passion versus a high-paying practical career', 'Mia believes life is too short for dull work, while Greg funds his hobbies with a corporate job.', 'Mia', 'Indie Artist', 'Kore', 'Greg', 'Tech Manager', 'Charon'],
  ['debate', 'สังคมไร้เงินสด 100% ดีจริงหรือเปล่า?', 'คุยเรื่องความสะดวกกับความเป็นส่วนตัวและความเสี่ยงระบบล่ม', 'B1-B2', 'The benefits and hidden risks of going completely cashless as a society', 'Ryan loves tapping his watch everywhere, while Nora worries about privacy and seniors.', 'Ryan', 'Fintech Fan', 'Puck', 'Nora', 'Privacy Advocate', 'Zephyr'],
  ['debate', 'ทำงานสัปดาห์ละ 4 วันเป็นไปได้ไหม?', 'วิเคราะห์เรื่องผลิตภาพการทำงานกับต้นทุนของบริษัท', 'C1', 'Should companies adopt a 4-day workweek with the same full-time pay?', 'Sophia cites productivity trials while Arthur questions service-industry realities.', 'Sophia', 'HR Strategist', 'Kore', 'Arthur', 'Operations VP', 'Fenrir'],
  ['debate', 'รถไฟฟ้า EV พร้อมแทนที่รถน้ำมันหรือยัง?', 'ถกเรื่องจุดชาร์จ แบตเตอรี่ ค่าบำรุงรักษา และสิ่งแวดล้อม', 'B1-B2', 'Whether electric vehicles are ready to completely replace gas cars', 'Luke loves instant EV torque while Hannah worries about long road-trip charging.', 'Luke', 'EV Owner', 'Charon', 'Hannah', 'Skeptical Driver', 'Zephyr'],
  ['debate', 'อ่านหนังสือเล่มจริง vs อีบุ๊กและหนังสือเสียง', 'ถกอรรถรสกลิ่นกระดาษกับความสะดวกพกพาพันเล่ม', 'A2-B1', 'Paper books versus e-readers and audiobooks for busy modern readers', 'Claire treasures underlined paperbacks while Ben listens to audiobooks on runs.', 'Claire', 'Bookstore Fan', 'Zephyr', 'Ben', 'Audiobook Fan', 'Puck'],

  // 6. tech (10)
  ['tech', 'AI จะแย่งงานหรือช่วยให้คนเก่งขึ้น?', 'บทสนทนาระดับ C1 เรื่องอนาคตอาชีพและการปรับตัวในยุค AI', 'C1', 'Whether AI tools will replace creative professionals or amplify human creativity', 'Sofia just saw a viral AI ad campaign and brings it up with Ethan over dinner.', 'Sofia', 'Film Editor', 'Zephyr', 'Ethan', 'AI Engineer', 'Fenrir'],
  ['tech', 'ตั้งค่าความปลอดภัยบัญชีออนไลน์', 'แนะนำวิธีกันแฮก ฟิชชิง และการใช้ Password Manager', 'A2-B1', 'Protecting online accounts from phishing scams using simple security habits', 'Max nearly clicked a fake bank SMS and asks Tara how to lock down his accounts.', 'Max', 'Everyday User', 'Puck', 'Tara', 'Cybersecurity Analyst', 'Kore'],
  ['tech', 'บ้านอัจฉริยะ Smart Home คุ้มไหม?', 'รีวิวไฟอัตโนมัติ หุ่นยนต์ดูดฝุ่น และลำโพงสั่งด้วยเสียง', 'A2-B1', 'Are smart home gadgets actually helpful or just expensive toys?', 'Leo automated his whole apartment while Mia laughs when his smart lights glitch.', 'Leo', 'Gadget Geek', 'Puck', 'Mia', 'Practical Friend', 'Zephyr'],
  ['tech', 'เริ่มหัดเขียนโค้ดตอนอายุ 30+', 'คุยแนวทางเลือกภาษาแรกและทำโปรเจกต์เล็กๆ ให้สนุก', 'B1-B2', 'Learning to code later in life and choosing the best first project', 'Kelly wants to automate boring spreadsheets and asks Liam where to start.', 'Kelly', 'Ops Coordinator', 'Kore', 'Liam', 'Senior Developer', 'Charon'],
  ['tech', 'แอปจดโน้ตและระบบจัดการงานที่เวิร์กจริง', 'เปรียบเทียบการจดลงสมุดกับแอปดิจิทัลอย่าง Notion', 'B1-B2', 'Building a simple productivity system without spending hours tweaking apps', 'Noah spent three hours color-coding his dashboard instead of doing tasks.', 'Noah', 'App Collector', 'Puck', 'Rachel', 'Productivity Coach', 'Zephyr'],
  ['tech', 'แว่น AR/VR จะมาแทนหน้าจอมือถือไหม?', 'จินตนาการการทำงานและการดูหนังในโลก Spatial Computing', 'C1', 'Whether lightweight AR glasses will eventually replace smartphones', 'Alex tested a new mixed-reality headset and debates its future with Nina.', 'Alex', 'Hardware Reviewer', 'Charon', 'Nina', 'UX Researcher', 'Kore'],
  ['tech', 'ดีท็อกซ์หน้าจอ: ลดเวลาไถมือถือวันละ 3 ชั่วโมง', 'แชร์วิธีตั้งค่ามือถือไม่ให้ดูดเวลาและหลับลึกขึ้น', 'A2-B1', 'Cutting daily phone screen time in half without missing important messages', 'Grace realized her screen time hit 7 hours a day and asks Sam for help.', 'Grace', 'Recovering Scroller', 'Zephyr', 'Sam', 'Focus Coach', 'Fenrir'],
  ['tech', 'เบื้องหลังการสร้างแอปมือถือคนเดียว', 'นักพัฒนาอินดี้เล่าขั้นตอนตั้งแต่ออกแบบจนถึงหาผู้ใช้กลุ่มแรก', 'B1-B2', 'How an indie developer ships a useful mobile app from scratch on weekends', 'Owen asks Priya how she validated her app idea before writing heavy code.', 'Owen', 'Aspiring Builder', 'Puck', 'Priya', 'Indie Maker', 'Kore'],
  ['tech', 'ปัญหา Deepfake และวิธีเช็กข่าวปลอม', 'คุยเรื่องการรู้เท่าทันสื่อและเครื่องมือตรวจสอบภาพ/เสียงปลอม', 'C1', 'Spotting AI-generated deepfakes and verifying breaking news responsibly', 'David and Elena discuss how to teach parents to recognize voice scams.', 'David', 'Journalist', 'Charon', 'Elena', 'Media Educator', 'Zephyr'],
  ['tech', 'เลือกซื้อหูฟังตัดเสียงรบกวนสำหรับทำงาน', 'เปรียบเทียบ In-ear กับ Over-ear ทั้งเรื่องเสียงและความสบาย', 'A2-B1', 'Choosing comfortable noise-canceling headphones for flights and focus work', 'Ben helps Zoe test headphones before her long international trip.', 'Ben', 'Audio Nerd', 'Fenrir', 'Zoe', 'Frequent Flyer', 'Kore'],

  // 7. business (10)
  ['business', 'พิตช์ไอเดียสตาร์ทอัพกับนักลงทุน', 'เสนอแอปสุขภาพ AI เจอนักลงทุนซักไซ้เรื่องรายได้และคู่แข่ง', 'C1', 'Pitching a seed-stage AI nutrition app to a skeptical venture capital partner', 'Alex finishes a 30-second pitch and Victor immediately probes retention.', 'Alex', 'Startup Founder', 'Puck', 'Victor', 'VC Investor', 'Fenrir'],
  ['business', 'เจรจาต่อรองราคาซัพพลายเออร์', 'คุยเรื่องขั้นต่ำการสั่งผลิต (MOQ) ส่วนลด และรอบจัดส่ง', 'B1-B2', 'Negotiating MOQ, unit pricing, and faster shipping with a supplier', 'Claire wants to test a small 300-unit first batch while keeping margins healthy.', 'Claire', 'Brand Owner', 'Zephyr', 'Marcus', 'Factory Sales Lead', 'Charon'],
  ['business', 'วางแผนยิงแอดและทำคอนเทนต์เปิดตัวสินค้า', 'ถกกลยุทธ์ Influencer กับวิดีโอสั้นในงบการตลาดจำกัด', 'B1-B2', 'Planning a lean product launch campaign using short video and micro-creators', 'Maya and Evan brainstorm how to get their first 1,000 paying customers.', 'Maya', 'Growth Marketer', 'Kore', 'Evan', 'Co-Founder', 'Puck'],
  ['business', 'เปิดร้านกาแฟเล็กๆ ต้องดูต้นทุนอะไรบ้าง?', 'วิเคราะห์ค่าเช่า ค่าวัตถุดิบ และจุดคุ้มทุนของธุรกิจคาเฟ่', 'B1-B2', 'Breaking down the hidden costs and break-even math of opening a neighborhood cafe', 'Theo dreams of opening a cozy espresso bar and runs the numbers with Daniel.', 'Theo', 'Aspiring Cafe Owner', 'Puck', 'Daniel', 'Small Business Mentor', 'Fenrir'],
  ['business', 'รับมือลูกค้าคอมเพลนบนโซเชียลอย่างมืออาชีพ', 'เปลี่ยนวิกฤตคอมเมนต์ลบให้กลายเป็นความประทับใจระยะยาว', 'B1-B2', 'Handling an angry public customer review with empathy and smart recovery', 'Sarah and Luke draft a calm, transparent response to a viral shipping delay.', 'Sarah', 'Customer Care Lead', 'Zephyr', 'Luke', 'PR Manager', 'Charon'],
  ['business', 'ขยายแบรนด์ไทยไปขายตลาดต่างประเทศ', 'คุยเรื่องการปรับแพ็กเกจจิง ช่องทางขาย และโลจิสติกส์ข้ามแดน', 'C1', 'Taking a local lifestyle brand global via cross-border e-commerce', 'Nora asks Arthur what mistakes first-time exporters usually make.', 'Nora', 'E-commerce Founder', 'Kore', 'Arthur', 'Global Trade Advisor', 'Fenrir'],
  ['business', 'ตั้งราคาสินค้าแบบพรีเมียมโดยไม่ต้องลดราคาสู้', 'คุยเรื่องการสร้างคุณค่าแบรนด์และการเล่าเรื่องสินค้า', 'C1', 'Positioning a product as premium instead of competing in a race-to-the-bottom price war', 'Victoria coaches Max on communicating craftsmanship and clear brand value.', 'Victoria', 'Brand Strategist', 'Zephyr', 'Max', 'Product Maker', 'Puck'],
  ['business', 'ประชุมวางแผน OKR ประจำไตรมาส', 'ตัดโปรเจกต์ไม่จำเป็นออกแล้วโฟกัส 3 เป้าหมายที่สร้างผลลัพธ์จริง', 'C1', 'Setting sharp quarterly OKRs and saying no to low-impact busywork', 'Rachel and Oliver narrow ten competing ideas down to three measurable goals.', 'Rachel', 'COO', 'Kore', 'Oliver', 'Head of Product', 'Charon'],
  ['business', 'สร้างรายได้จากคอนเทนต์และคอร์สออนไลน์', 'แชร์วิธีเปลี่ยนความเชี่ยวชาญให้เป็นสินค้าดิจิทัลที่ขายได้จริง', 'B1-B2', 'Turning specialized skills into a trustworthy online workshop and newsletter', 'Priya explains how she built an engaged audience before launching her first course.', 'Priya', 'Creator Entrepreneur', 'Zephyr', 'Chris', 'Consultant', 'Fenrir'],
  ['business', 'แก้ปัญหาหุ้นส่วนธุรกิจเห็นไม่ตรงกัน', 'สื่อสารอย่างตรงไปตรงมาเรื่องทิศทางบริษัทและการแบ่งหน้าที่', 'C1', 'Resolving a co-founder disagreement over fast growth versus steady profitability', 'Jordan wants to stay bootstrapped while Sam thinks raising capital is safer.', 'Jordan', 'Co-Founder (Product)', 'Kore', 'Sam', 'Co-Founder (Sales)', 'Charon'],

  // 8. health (10)
  ['health', 'พอดแคสต์: นิสัยเล็กๆ ที่เปลี่ยนชีวิต', 'คุยเรื่องการสร้างวินัยและเลิกผัดวันประกันพรุ่งแบบทำได้จริง', 'B1-B2', 'A lively podcast about building tiny daily habits and beating procrastination', 'Sam asks Dr. Elena why most resolutions fail by February.', 'Sam', 'Podcast Host', 'Charon', 'Dr. Elena', 'Psychologist', 'Zephyr', 'podcast'],
  ['health', 'แก้ปัญหานอนไม่หลับและตื่นมาไม่สดชื่น', 'แชร์รูทีนก่อนนอน การงดคาเฟอีน และวิธีปล่อยวางความเครียด', 'A2-B1', 'Fixing poor sleep quality with a calm wind-down routine and morning sunlight', 'Hannah complains she scrolls in bed until 1 AM and asks Zoe for practical fixes.', 'Hannah', 'Tired Designer', 'Kore', 'Zoe', 'Sleep Coach', 'Zephyr'],
  ['health', 'ซ้อมวิ่งมาราธอนแรกจากศูนย์', 'วางแผนซ้อมวิ่ง 10K แรก การเลือกรองเท้า และการป้องกันบาดเจ็บ', 'A2-B1', 'Training for a first 10K race from scratch without burning out or getting injured', 'Ryan signed up for a charity run and gets beginner pacing tips from Luke.', 'Ryan', 'New Runner', 'Puck', 'Luke', 'Running Buddy', 'Charon'],
  ['health', 'จัดการอาการออฟฟิศซินโดรมและปวดหลัง', 'คุยเรื่องการจัดโต๊ะทำงาน ท่ายืดเหยียด และการลุกเดินทุกชั่วโมง', 'A2-B1', 'Relieving neck stiffness and desk fatigue with ergonomic tweaks and quick stretches', 'Liam’s shoulders feel like rocks after coding all week and Mia shows him simple fixes.', 'Liam', 'Developer', 'Puck', 'Mia', 'Physiotherapist', 'Kore'],
  ['health', 'วิธีฟื้นใจจากภาวะหมดไฟ (Burnout)', 'พูดคุยอย่างอบอุ่นเรื่องการตั้งขอบเขตเวลาทำงานและพักใจ', 'B1-B2', 'Recognizing early signs of burnout and setting healthy emotional boundaries', 'Chris admits he feels constantly drained and talks openly with Dr. Elena.', 'Chris', 'Overworked Lead', 'Fenrir', 'Dr. Elena', 'Wellness Coach', 'Zephyr'],
  ['health', 'เลือกกินอาหารดีๆ เวลากินข้าวนอกบ้าน', 'เทคนิคสั่งอาหารให้ได้โปรตีนและผักครบโดยยังอร่อยมีความสุข', 'A2-B1', 'Making balanced food choices when eating out with coworkers every day', 'Owen asks Amy how she stays energetic without strict calorie counting.', 'Owen', 'Office Worker', 'Charon', 'Amy', 'Dietitian', 'Kore'],
  ['health', 'ฝึกสมาธิ 5 นาทีสำหรับคนคิดฟุ้งซ่าน', 'คุยเรื่อง Mindfulness แบบเรียบง่ายที่ทำได้ระหว่างนั่งรถไฟฟ้า', 'B1-B2', 'Practical 5-minute breathing and mindfulness resets for overthinkers', 'Tessa says she can’t sit still for meditation and Claire introduces active mindfulness.', 'Tessa', 'Busy Mind', 'Zephyr', 'Claire', 'Mindfulness Guide', 'Kore'],
  ['health', 'ลดน้ำตาล 14 วันจะเกิดอะไรขึ้น?', 'เพื่อนสองคนลองชาเลนจ์งดชานมและขนมหวานแล้วมาเล่าความเปลี่ยนแปลง', 'A2-B1', 'Comparing notes halfway through a 14-day low-sugar challenge', 'Noah is craving bubble tea badly while Emma says her afternoon crashes disappeared.', 'Noah', 'Sweet Tooth', 'Puck', 'Emma', 'Challenge Partner', 'Kore'],
  ['health', 'ดูแลสุขภาพสายตาสำหรับคนจ้องจอทั้งวัน', 'กฎ 20-20-20 แสงหน้าจอ และสัญญาณเตือนที่ควรไปตรวจตา', 'A2-B1', 'Preventing digital eye strain during long study and work sessions', 'Kelly’s eyes feel dry every evening and Dr. Sam walks her through easy habits.', 'Kelly', 'Student', 'Zephyr', 'Dr. Sam', 'Optometrist', 'Charon'],
  ['health', 'ทำไมการเดินวันละ 8,000 ก้าวถึงเปลี่ยนสุขภาพได้?', 'คุยเรื่องการออกกำลังกายเบาๆ ที่ทำต่อเนื่องได้ตลอดชีวิต', 'A2-B1', 'Why consistent daily walking often beats intense sporadic workouts', 'Ben and Nora share fun ways to sneak more walking into busy weekdays.', 'Ben', 'Podcast Guest', 'Fenrir', 'Nora', 'Health Writer', 'Kore'],

  // 9. social (10)
  ['social', 'ชวนคุยกับคนแปลกหน้าในงาน Networking', 'ฝึกเปิดบทสนทนาอย่างเป็นธรรมชาติไม่เขินอายในงานสัมมนา', 'A2-B1', 'Making effortless small talk with a stranger at an industry mixer', 'Alex and Maya both stand near the coffee table and start chatting naturally.', 'Alex', 'Attendee', 'Puck', 'Maya', 'Event Speaker', 'Kore'],
  ['social', 'ปฏิเสธคำชวนอย่างสุภาพไม่ให้เสียน้ำใจ', 'ฝึกพูดปฏิเสธเวลาเหนื่อยหรืองานยุ่งอย่างอบอุ่นและจริงใจ', 'A2-B1', 'Politely turning down a weekend invitation without feeling guilty', 'Grace feels stretched thin and tells Chloe honestly she needs a quiet Sunday.', 'Grace', 'Introvert Friend', 'Zephyr', 'Chloe', 'Understanding Friend', 'Kore'],
  ['social', 'เพื่อนสนิทกลับมาเจอกันหลังแยกย้ายไป 5 ปี', 'อัปเดตชีวิตและระลึกความหลังสมัยเรียนอย่างอบอุ่น', 'B1-B2', 'Reconnecting with an old college friend after living in different cities for five years', 'Daniel and Sofia meet at their old favorite diner and catch up on everything.', 'Daniel', 'Old Classmate', 'Charon', 'Sofia', 'Returning Friend', 'Zephyr'],
  ['social', 'วางแผนเซอร์ไพรส์วันครบรอบแต่งงานพ่อแม่', 'พี่น้องช่วยกันคิดธีมงาน ดินเนอร์ และของขวัญซึ้งๆ', 'A2-B1', 'Two siblings secretly planning a 30th anniversary dinner for their parents', 'Leo and Ella try to keep the surprise hidden from their super observant mom.', 'Leo', 'Older Brother', 'Puck', 'Ella', 'Younger Sister', 'Kore'],
  ['social', 'สื่อสารกันเรื่องการแบ่งงานบ้านในคู่รัก', 'คุยกันอย่างเข้าใจและยุติธรรมเรื่องเวลาพักผ่อนและงานบ้าน', 'B1-B2', 'Having an honest, caring conversation about dividing household chores fairly', 'Ethan and Hannah talk calmly about balancing cooking, laundry, and free time.', 'Ethan', 'Partner', 'Fenrir', 'Hannah', 'Partner', 'Zephyr'],
  ['social', 'ให้กำลังใจเพื่อนที่เพิ่งพลาดสัมภาษณ์งานในฝัน', 'ฝึกการรับฟังอย่างเข้าใจและช่วยเพื่อนตั้งหลักใหม่', 'B1-B2', 'Comforting a close friend who just received a painful job rejection email', 'Max feels discouraged after five interview rounds, and Lily listens warmly.', 'Max', 'Applicant', 'Puck', 'Lily', 'Supportive Bestie', 'Kore'],
  ['social', 'ปรับความเข้าใจหลังเผลอพูดแรงใส่เพื่อน', 'ฝึกการขอโทษอย่างจริงใจและการให้อภัยอย่างผู้ใหญ่', 'B1-B2', 'Apologizing sincerely after snapping at a close friend during a stressful day', 'Ryan calls Nora to own up to his impatient tone yesterday.', 'Ryan', 'Apologetic Friend', 'Charon', 'Nora', 'Close Friend', 'Zephyr'],
  ['social', 'ย้ายไปอยู่ต่างประเทศคนเดียวและรับมือ Homesick', 'คุยเรื่องการปรับตัว หาเพื่อนใหม่ และความภูมิใจในตัวเอง', 'B1-B2', 'Dealing with homesickness during the first winter studying abroad', 'Ivy video-calls her cousin Sam back home to share her highs and lows.', 'Ivy', 'Exchange Student', 'Kore', 'Sam', 'Older Cousin', 'Fenrir'],
  ['social', 'วิธีจำชื่อคนและทำให้คนชอบคุยกับเรา', 'แลกเปลี่ยนเคล็ดลับการฟังอย่างตั้งใจและเสน่ห์ในการสื่อสาร', 'B1-B2', 'Practical social habits that make people genuinely enjoy talking with you', 'Claire asks Arthur why everyone always opens up to him within five minutes.', 'Claire', 'Curious Learner', 'Zephyr', 'Arthur', 'Communication Coach', 'Charon'],
  ['social', 'เลี้ยงสัตว์ตัวแรกในชีวิต: แมว vs หมา', 'คู่เพื่อนช่วยกันชั่งน้ำหนักเรื่องเวลา พื้นที่ และค่าดูแล', 'A2-B1', 'Deciding whether to adopt a playful puppy or an independent cat for an apartment', 'Mia wants a golden retriever while Owen argues a rescue cat fits their schedule.', 'Mia', 'Dog Fan', 'Kore', 'Owen', 'Cat Fan', 'Puck'],

  // 10. culture (10)
  ['culture', 'รีวิวหนังไซไฟเรื่องดังหลังออกจากโรง', 'ถกตอนจบแบบหักมุมและทฤษฎีลับที่ซ่อนอยู่ในเรื่อง', 'B1-B2', 'Debating a mind-bending sci-fi movie ending right after walking out of the cinema', 'Jake is blown away by the final twist while Tessa thinks there is a huge plot hole.', 'Jake', 'Movie Buff', 'Puck', 'Tessa', 'Film Critic', 'Kore'],
  ['culture', 'แนะนำซีรีส์น่าดูสำหรับวันหยุดยาว', 'ชวนเพื่อนดูซีรีส์สืบสวน สารคดี และคอมเมดี้แบบไม่สปอยล์', 'A2-B1', 'Recommending binge-worthy mystery and comedy shows for a rainy weekend', 'Emma asks Noah for a fun show with short 30-minute episodes.', 'Emma', 'Weekend Viewer', 'Zephyr', 'Noah', 'Series Encyclopedia', 'Charon'],
  ['culture', 'ความแตกต่างวัฒนธรรมการทำงานตะวันตก vs เอเชีย', 'คุยเรื่องการแสดงความคิดเห็น การให้ฟีดแบ็ก และลำดับอาวุโส', 'C1', 'Comparing direct Western workplace feedback with high-context Asian communication', 'Priya and Marcus share funny cultural misunderstandings from global teams.', 'Priya', 'Global PM', 'Kore', 'Marcus', 'Regional Lead', 'Fenrir'],
  ['culture', 'พอดแคสต์: เคล็ดลับเรียนภาษาที่สองให้พูดได้จริง', 'คุยเรื่องการฝึกฟังแบบ Immersion และการกล้าพูดแบบไม่กลัวผิด', 'B1-B2', 'Podcast discussion on why immersion and speaking early beat memorizing textbooks', 'Sam interviews polyglot Claire on how she became fluent in three languages.', 'Sam', 'Podcast Host', 'Charon', 'Claire', 'Polyglot Guest', 'Zephyr', 'podcast'],
  ['culture', 'เพลงที่เปิดวนทั้งสัปดาห์และคอนเสิร์ตในฝัน', 'แลกเปลี่ยนเพลย์ลิสต์ทำงานและเล่าความประทับใจจากคอนเสิร์ตสด', 'A2-B1', 'Swapping focus playlists and reminiscing about unforgettable live concerts', 'Liam and Zoe compare indie acoustic playlists and dream festival lineups.', 'Liam', 'Music Fan', 'Puck', 'Zoe', 'Concert Goer', 'Kore'],
  ['culture', 'ทำไมคนยุคใหม่ชอบถ่ายรูปฟิล์มและฟังแผ่นเสียง?', 'คุยเรื่องเสน่ห์ของของแอนะล็อกในโลกดิจิทัลที่เร็วเกินไป', 'B1-B2', 'Why vinyl records and 35mm film cameras are making a comeback with Gen Z', 'Ethan just developed his first roll of film and tells Sofia why slowing down feels good.', 'Ethan', 'Film Photographer', 'Fenrir', 'Sofia', 'Vinyl Collector', 'Zephyr'],
  ['culture', 'หนังสือเล่มเดียวที่เปลี่ยนมุมมองชีวิตคุณ', 'แลกเปลี่ยนข้อคิดจากหนังสือเล่มโปรดแบบกระชับได้ใจความ', 'B1-B2', 'Sharing the one book that completely reshaped how we think about time and success', 'Daniel and Nora trade book recommendations over Sunday tea.', 'Daniel', 'Non-Fiction Reader', 'Charon', 'Nora', 'Novel Lover', 'Kore'],
  ['culture', 'เกมโปรดที่เล่นกับเพื่อนแล้วหัวเราะท้องแข็ง', 'คุยเรื่องบอร์ดเกมและเกม Co-op ที่ช่วยสานสัมพันธ์', 'A2-B1', 'Talking about chaotic co-op video games and board game nights with friends', 'Ben and Owen plan Friday board game night and tease each other’s strategies.', 'Ben', 'Board Game Host', 'Puck', 'Owen', 'Competitive Gamer', 'Fenrir'],
  ['culture', 'สำนวนอังกฤษที่ฝรั่งใช้บ่อยแต่ไม่มีในตำรา', 'ติวเตอร์สองคนยกตัวอย่างสำนวนธรรมชาติพร้อมเล่าสถานการณ์จริง', 'B1-B2', 'Two native speakers playfully showcasing everyday idioms learners rarely see in textbooks', 'Rachel and Oliver act out idioms like "play it by ear" and "call it a day" naturally.', 'Rachel', 'Language Host', 'Zephyr', 'Oliver', 'Co-Host', 'Charon', 'podcast'],
  ['culture', 'จินตนาการโลกในอีก 20 ปีข้างหน้า', 'คุยสนุกๆ เรื่องเมืองลอยฟ้า การเดินทาง และชีวิตประจำวันปี 2046', 'C1', 'Playfully imagining everyday life, cities, and education twenty years from now', 'Victoria and Alex debate which sci-fi predictions will actually come true.', 'Victoria', 'Futurist Writer', 'Kore', 'Alex', 'Tech Optimist', 'Puck'],
];

const CN_SEEDS: RawSeed[] = [
  // 1. daily (10)
  ['daily', 'นัดดื่มชานมเม้าท์เรื่องงานกับเพื่อนซี้', 'เพื่อนสนิทคุยเรื่องงานช่วงนี้ ร้านชานมใหม่ และแพลนเสาร์-อาทิตย์', 'A2-B1', '两位好朋友下班后在奶茶店聊天，吐槽加班并计划周末放松', '小美刚点完一杯少糖珍珠奶茶，看到阿明一脸疲惫地走进店里。', '小美 (เสี่ยวเหม่ย)', '设计师', 'Kore', '阿明 (อาหมิง)', '程序员', 'Puck'],
  ['daily', 'ตกลงกติกาอยู่หอกับรูมเมตใหม่', 'คุยเรื่องเวรทำความสะอาด ค่าน้ำค่าไฟ และเวลานอน', 'A2-B1', '新搬进合租房的两位室友商量卫生值日、水电费分摊和作息习惯', '安安和小宇刚整理完行李，坐在客厅里轻松定下室友公约。', '安安 (อันอัน)', '研究生', 'Zephyr', '小宇 (เสี่ยวอวี่)', '上班族', 'Charon'],
  ['daily', 'ช่วยเพื่อนเลือกซื้อโน้ตบุ๊กใหม่', 'เปรียบเทียบน้ำหนัก แบตเตอรี่ และความคุ้มค่าให้ตรงงบ', 'A2-B1', '帮朋友挑选既轻便又性价比高的笔记本电脑', '林琳想换一台适合办公和剪辑的电脑，向懂数码的陈浩请教。', '林琳 (หลินหลิน)', '自媒体人', 'Kore', '陈浩 (เฉินฮ่าว)', '数码达人', 'Fenrir'],
  ['daily', 'เล่าความฝันแปลกๆ เมื่อคืนให้เพื่อนขำ', 'ชวนคุยเรื่องฝันสุดฮาและนิสัยชอบนอนดึกไถมือถือ', 'A2-B1', '分享昨晚离奇又搞笑的梦境，顺便吐槽熬夜刷手机的习惯', '雨桐笑着说昨晚梦见自己穿着拖鞋去参加重要演讲。', '雨桐 (อวี่ถง)', '插画师', 'Zephyr', '大伟 (ต้าเหว่ย)', '咖啡师', 'Puck'],
  ['daily', 'ชวนเพื่อนสายขี้เซาไปวิ่งตอนเช้า', 'เพื่อนสายฟิตชวนเพื่อนสายนอนตื่นตีห้าครึ่งไปออกกำลังกาย', 'A2-B1', '劝爱赖床的好朋友一起早起去公园慢跑打卡', '苏苏兴致勃勃约阿凯明早六点跑步，阿凯找各种借口推辞。', '苏苏 (ซูซู)', '健身达人', 'Kore', '阿凯 (อาข่าย)', '熬夜党', 'Puck'],
  ['daily', 'พาสุนัขเดินเล่นในสวนสาธารณะ', 'เจ้าของน้องหมาสองคนคุยเรื่องวิธีฝึกและนิสัยน่ารักของสัตว์เลี้ยง', 'A2-B1', '两位养狗人士在公园遛狗时聊起宠物趣事和训练技巧', '小雪的柯基跑去抢老王手里的小球，两人顺势聊了起来。', '小雪 (เสี่ยวเสวี่ย)', '宠物主人', 'Zephyr', '老王 (เหล่าหวัง)', '宠物医生', 'Charon'],
  ['daily', 'แกะกล่องของที่เพิ่งกดสั่งช่วงโปร 11.11', 'หัวเราะกับของที่สั่งเพราะลดราคาและเรื่องไม่ตรงปกฮาๆ', 'A2-B1', '双十一拆快递现场，分享买到超值好物和踩雷的搞笑经历', '婷婷刚拆开一个比照片大三倍的台灯，笑得停不下来。', '婷婷 (ถิงถิง)', '网购达人', 'Kore', '子轩 (จื่อเซวียน)', '极简主义者', 'Fenrir'],
  ['daily', 'แต่งห้องเช่าเล็กๆ ให้น่าอยู่แบบประหยัด', 'ชวนเพื่อนช่วยวางเฟอร์นิเจอร์และแนะนำของแต่งห้องราคาเบาๆ', 'A2-B1', '用有限预算把刚租的小单间布置得温馨实用', '阿明搬进新公寓，请擅长收纳的小美帮忙出主意。', '阿明 (อาหมิง)', '新租客', 'Puck', '小美 (เสี่ยวเหม่ย)', '收纳控', 'Zephyr'],
  ['daily', 'ติดฝนหน้าห้างระหว่างรอรถกลับบ้าน', 'คุยเรื่องอากาศแปรปรวน รถติด และร้านก๋วยเตี๋ยวร้อนๆ แถวนี้', 'A2-B1', '突然下起大雨，两人在商场门口避雨顺便聊起附近美食', '小周和赵哥看着瓢泼大雨，商量先去旁边吃碗热腾腾的面。', '小周 (เสี่ยวโจว)', '白领', 'Kore', '赵哥 (พี่จ้าว)', '摄影师', 'Charon'],
  ['daily', 'วางแผนเก็บเงินก้อนแรกของปีนี้', 'แชร์วิธีออมเงินและคุมค่าใช้จ่ายรายเดือนแบบไม่เครียด', 'B1-B2', '分享轻松记账和存钱的小技巧，聊如何戒掉冲动消费', '安安想今年存下一笔应急基金，向擅长理财的张经理取经。', '安安 (อันอัน)', '职场新人', 'Zephyr', '张经理 (ผจก.จาง)', '理财达人', 'Fenrir'],

  // 2. career (10)
  ['career', 'จำลองสัมภาษณ์งานบริษัทจีน', 'ฟังคำถามสัมภาษณ์ยอดฮิตและวิธีตอบอย่างมืออาชีพเป็นภาษาจีน', 'B1-B2', '一家跨境电商公司的终面，面试官与应聘者聊项目经验与规划', '张经理欢迎小周参加复试，并请他分享最有成就感的项目。', '张经理 (ผจก.จาง)', '资深面试官', 'Charon', '小周 (เสี่ยวโจว)', '应聘者', 'Zephyr', 'podcast'],
  ['career', 'คุยขอปรับเงินเดือนกับหัวหน้า', 'ใช้ผลงานจริงและตัวเลขเจรจาขอปรับฐานเงินเดือนอย่างสุภาพ', 'B1-B2', '年度绩效面谈中，用具体业绩向主管礼貌争取加薪', '林琳整理了过去一年的项目成果，约李总进行一对一沟通。', '林琳 (หลินหลิน)', '资深专员', 'Kore', '李总 (คุณหลี่)', '部门总监', 'Fenrir'],
  ['career', 'เคลียร์งานด่วนก่อนส่งลูกค้าพรุ่งนี้', 'ประสานงานแบ่งหน้าที่และแก้ปัญหาคอขวดให้ทันเดดไลน์', 'B1-B2', '客户临时修改需求，团队紧急沟通分工确保明早按时交付', '大伟刚收到客户修改意见，立刻找设计师小美对方案。', '大伟 (ต้าเหว่ย)', '项目经理', 'Puck', '小美 (เสี่ยวเหม่ย)', '主设计师', 'Zephyr'],
  ['career', 'วันแรกในบริษัทใหม่กับรุ่นพี่ใจดี', 'รุ่นพี่แนะนำทีม ร้านอาหารกลางวัน และเคล็ดลับปรับตัว', 'A2-B1', '入职第一天，热心前辈带新人熟悉办公环境和团队文化', '阿凯带刚入职的小雪熟悉工位，并分享公司里的实用小贴士。', '阿凯 (อาข่าย)', '团队前辈', 'Charon', '小雪 (เสี่ยวเสวี่ย)', '新同事', 'Kore'],
  ['career', 'ปรึกษาเพื่อนเรื่องเปลี่ยนสายอาชีพตอนวัย 30', 'ชั่งใจระหว่างงานเดิมที่มั่นคงกับสายงานใหม่ที่เติบโตไว', 'B1-B2', '三十岁想跨行转岗，和朋友分析风险、准备步骤和心态', '小宇觉得现在的工作遇到瓶颈，向已经成功转行的雨桐请教。', '小宇 (เสี่ยวอวี่)', '会计师', 'Fenrir', '雨桐 (อวี่ถง)', '交互设计师', 'Zephyr'],
  ['career', 'ซ้อมพรีเซนต์งานก่อนขึ้นพูดจริง', 'เพื่อนร่วมงานช่วยคอมเมนต์โครงสร้างสไลด์และน้ำเสียง', 'B1-B2', '重要汇报前的彩排，同事帮忙挑重点并优化表达节奏', '陈浩试讲季度总结开头，苏苏帮他把内容改得更有亮点。', '陈浩 (เฉินฮ่าว)', '产品负责人', 'Charon', '苏苏 (ซูซู)', '演讲顾问', 'Kore'],
  ['career', 'คุยเปิดใจกับเพื่อนร่วมงานที่ส่งงานช้า', 'ให้ฟีดแบ็กอย่างสร้างสรรค์เพื่อแก้ปัญหาโดยไม่บาดหมาง', 'B1-B2', '如何温和又清晰地和经常拖延进度的同事沟通协作流程', '婷婷主动找阿明聊交接节奏，一起找到更顺畅的合作方式。', '婷婷 (ถิงถิง)', '项目统筹', 'Zephyr', '阿明 (อาหมิง)', '开发工程师', 'Puck'],
  ['career', 'รับงานฟรีแลนซ์เสริมหลังเลิกงาน', 'คุยเรื่องการตั้งราคา การทำสัญญา และวิธีแบ่งเวลาไม่ให้เหนื่อยเกิน', 'B1-B2', '下班后接自由职业副业，讨论如何合理报价并平衡精力', '大伟问全职自由职业的安安怎么跟客户谈报价不吃亏。', '大伟 (ต้าเหว่ย)', '兼职剪辑师', 'Puck', '安安 (อันอัน)', '自由插画师', 'Kore'],
  ['career', 'ให้ HR ช่วยเกลาเรซูเม่ให้โดดเด่น', 'เรียนรู้วิธีเขียนผลงานให้กระชับและดึงดูดสายตาบริษัทชั้นนำ', 'A2-B1', '资深招聘顾问帮求职者修改简历，突出核心亮点', '王姐帮刚毕业的小周看简历，教他用数据展示实习成绩。', '王姐 (เจ๊หวัง)', '资深HR', 'Zephyr', '小周 (เสี่ยวโจว)', '求职者', 'Charon'],
  ['career', 'แจ้งลาออกและส่งมอบงานอย่างมืออาชีพ', 'รักษาความสัมพันธ์ที่ดีกับหัวหน้าและวางแผนส่งต่อทีมราบรื่น', 'C1', '因为拿到海外发展机会向老东家体面辞职并安排交接', '雨桐向一直照顾她的李总表达感谢，并细致说明交接计划。', '雨桐 (อวี่ถง)', '市场主管', 'Kore', '李总 (คุณหลี่)', '公司副总', 'Fenrir'],

  // 3. travel (10)
  ['travel', 'วางแผนเที่ยวเฉิงตู (สายกิน vs สายถ่ายรูป)', 'เพื่อนสองคนตกลงแพลนดูแพนด้าและกินหม้อไฟหมาล่า', 'A2-B1', '两位朋友计划去成都玩四天，一个只想吃火锅，一个想打卡拍照', '安安兴奋地说要去熊猫基地拍照，但大伟满脑子都是麻辣火锅。', '安安 (อันอัน)', '摄影达人', 'Kore', '大伟 (ต้าเหว่ย)', '资深吃货', 'Puck'],
  ['travel', 'เช็กอินโรงแรมแล้วห้องไม่ตรงที่จอง', 'เจรจาขอเปลี่ยนเป็นห้องวิวแม่น้ำอย่างสุภาพกับผู้จัดการโรงแรม', 'A2-B1', '办理入住时发现房型有误，礼貌与大堂经理协商升级解决', '小雪拿出订单确认自己订的是江景房，赵经理立刻查看处理。', '小雪 (เสี่ยวเสวี่ย)', '住客', 'Zephyr', '赵经理 (ผจก.จ้าว)', '酒店大堂经理', 'Charon'],
  ['travel', 'กระเป๋าเดินทางมาไม่ถึงที่สนามบิน', 'แจ้งเคาน์เตอร์สายการบินตามกระเป๋าและให้ส่งตามไปที่โรงแรม', 'A2-B1', '抵达机场后行李延误，向航司工作人员登记并安排派送酒店', '阿明在行李转盘等了半小时没见到箱子，赶紧找地勤帮忙。', '阿明 (อาหมิง)', '旅客', 'Puck', '林琳 (หลินหลิน)', '航司地勤', 'Kore'],
  ['travel', 'เช่ารถขับเที่ยวเองในยูนนาน', 'สอบถามเรื่องประกันรถ เส้นทางภูเขา และจุดจอดชาร์จไฟ', 'B1-B2', '自驾游租车柜台沟通保险条款、路况建议和还车流程', '陈浩准备自驾去大理和丽江，仔细向租车顾问确认保险细节。', '陈浩 (เฉินฮ่าว)', '自驾游客', 'Fenrir', '苏苏 (ซูซู)', '租车顾问', 'Zephyr'],
  ['travel', 'หลงทางในตรอกเก่าและถามทางคนพื้นที่', 'ขอคำแนะนำเส้นทางรถไฟใต้ดินและร้านลับอร่อยๆ', 'A2-B1', '在老城区胡同里迷路，向热心的当地人问路并顺便打听好吃的', '婷婷分不清地铁口方向，向路过的老王打听怎么去鼓楼。', '婷婷 (ถิงถิง)', '自由行游客', 'Kore', '老王 (เหล่าหวัง)', '热心市民', 'Charon'],
  ['travel', 'เที่ยวคนเดียวครั้งแรก vs ไปเที่ยวเป็นแก๊ง', 'แชร์เรื่องสนุกและความอิสระของการแบ็กแพ็กคนเดียว', 'B1-B2', '对比一个人说走就走的自由和跟朋友结伴出游的热闹', '小宇刚从云南独旅回来，兴致勃勃给小美讲一路上的趣事。', '小宇 (เสี่ยวอวี่)', '独旅爱好者', 'Puck', '小美 (เสี่ยวเหม่ย)', '结伴旅行党', 'Kore'],
  ['travel', 'ไฟลต์ดีเลย์ 4 ชั่วโมง คุยกับคนข้างๆ ที่เกต', 'เปิดบทสนทนาอย่างเป็นกันเองระหว่างรอขึ้นเครื่อง', 'A2-B1', '航班延误四个小时，两位陌生旅客在登机口聊起各自的目的地', '阿凯和雨桐同时听到延误广播，顺口聊起了这次出差和旅行。', '阿凯 (อาข่าย)', '出差白领', 'Charon', '雨桐 (อวี่ถง)', '建筑师', 'Zephyr'],
  ['travel', 'ขอเลทเช็กเอาต์และฝากกระเป๋าที่โรงแรม', 'คุยกับพนักงานต้อนรับขอเช็กเอาต์บ่ายสองและจองรถไปสนามบิน', 'A2-B1', '因为是晚班机，向酒店前台申请延迟退房并寄存行李', '大伟希望把退房时间延到下午两点，并顺便问机场大巴时刻表。', '大伟 (ต้าเหว่ย)', '住客', 'Puck', '安安 (อันอัน)', '酒店礼宾员', 'Kore'],
  ['travel', 'จัดกระเป๋าใบเดียวเที่ยว 10 วันหลายสภาพอากาศ', 'แชร์เทคนิคจัดกระเป๋าเบาๆ ไม่ต้องโหลดใต้ท้องเครื่อง', 'A2-B1', '分享轻装出行秘诀，只带一个登机箱玩转十天行程', '小美想带五套衣服和三双鞋，陈浩教她怎么精简打包。', '小美 (เสี่ยวเหม่ย)', '行李满满党', 'Zephyr', '陈浩 (เฉินฮ่าว)', '极简旅行者', 'Fenrir'],
  ['travel', 'พักโฮมสเตย์ท้องถิ่น vs โรงแรมห้าดาว', 'แลกเปลี่ยนความประทับใจเรื่องบรรยากาศ ความสะดวก และงบประมาณ', 'B1-B2', '旅行住宿选有烟火气的特色民宿还是省心的连锁酒店', '小周爱住能跟房东聊天的民宿，林琳则更看重隔音和服务。', '小周 (เสี่ยวโจว)', '民宿粉丝', 'Puck', '林琳 (หลินหลิน)', '酒店控', 'Kore'],

  // 4. food (10)
  ['food', 'ต่อราคาสุดมันส์ที่ตลาดกลางคืน', 'ฟังลีลาต่อราคากับแม่ค้าจีนสายฮา ได้ศัพท์ช้อปปิ้งเพียบ', 'A2-B1', '游客在夜市看中一件复古夹克，和热情健谈的老板讨价还价', '小宇试穿夹克，王姐立刻夸他特别帅并报了一个高价。', '王姐 (เจ๊หวัง)', '夜市服装老板', 'Zephyr', '小宇 (เสี่ยวอวี่)', '精明游客', 'Puck'],
  ['food', 'สั่งหม้อไฟเสฉวนและเลือกระดับความเผ็ด', 'คุยเรื่องน้ำซุปสองช่อง เมนูเด็ด และน้ำจิ้มสูตรอร่อย', 'A2-B1', '在成都火锅店点鸳鸯锅、推荐必点菜品并调配招牌蘸料', '大伟带第一次吃正宗重庆火锅的婷婷点菜，教她怎么涮毛肚。', '大伟 (ต้าเหว่ย)', '火锅老饕', 'Charon', '婷婷 (ถิงถิง)', '微辣选手', 'Kore'],
  ['food', 'แชร์สูตรทำกับข้าวง่ายๆ ใน 15 นาที', 'เมนูทำเองหลังเลิกงานสำหรับคนอยู่คอนโด', 'A2-B1', '上班族互换十五分钟快手晚餐食谱，健康又省钱', '阿明吃腻了外卖，请爱做饭的苏苏教他几道零失败家常菜。', '阿明 (อาหมิง)', '厨房新手', 'Puck', '苏苏 (ซูซู)', '美食博主', 'Kore'],
  ['food', 'ชิมชาจีนกับเจ้าของร้านชาแบบดั้งเดิม', 'คุยเรื่องชาอู่หลง ชาผู่เอ๋อร์ กลิ่นหอม และวิธีชงให้ไม่ขม', 'B1-B2', '在茶室品尝乌龙茶和普洱茶，了解冲泡水温与回甘风味', '老王给刚入门的雨桐泡了一壶铁观音，耐心讲解闻香品茶。', '老王 (เหล่าหวัง)', '茶室主理人', 'Charon', '雨桐 (อวี่ถง)', '品茶新手', 'Zephyr'],
  ['food', 'ขอเปลี่ยนสินค้ามีตำหนิที่ร้านในห้าง', 'สื่อสารอย่างสุภาพชัดเจนเพื่อเปลี่ยนไซส์หรือคืนเงิน', 'A2-B1', '刚买的运动鞋发现脱胶，带着小票去门店协商换货', '小周拿着购物小票来到专柜，请店员帮忙检查并更换新鞋。', '小周 (เสี่ยวโจว)', '顾客', 'Fenrir', '小雪 (เสี่ยวเสวี่ย)', '门店主管', 'Kore'],
  ['food', 'เลือกร้านเลี้ยงวันเกิดเพื่อนทั้งกลุ่ม', 'หาจุดลงตัวระหว่างคนกินเผ็ด คนกินมังสวิรัติ และสายเนื้อ', 'A2-B1', '帮八位口味各异的朋友挑选生日聚餐餐厅', '安安和阿凯要在川菜、粤菜和烤肉之间选出大家都能吃的店。', '安安 (อันอัน)', '聚会组织者', 'Zephyr', '阿凯 (อาข่าย)', '美食雷达', 'Puck'],
  ['food', 'ร้านสตรีตฟู้ดข้างทาง vs ภัตตาคารหรู', 'ถกเสน่ห์อาหารริมทางกับประสบการณ์ร้านอาหารระดับพรีเมียม', 'B1-B2', '讨论接地气的夜市小吃和精致高端餐厅各自不可替代的魅力', '大伟觉得十块钱的煎饼果子最有灵魂，林琳喜欢精致餐厅的仪式感。', '大伟 (ต้าเหว่ย)', '夜市死忠粉', 'Puck', '林琳 (หลินหลิน)', '精致餐饮控', 'Zephyr'],
  ['food', 'ทำข้าวกล่องคลีนไปกินที่ออฟฟิศ', 'คุยเรื่องการเตรียมมื้อเที่ยงให้อร่อย ไม่จืดชืด และประหยัดเงิน', 'A2-B1', '分享高蛋白减脂便当的调味秘诀，告别难吃水煮鸡胸肉', '苏苏教陈浩怎么用简单酱料把减脂餐做得像餐厅一样香。', '苏苏 (ซูซู)', '营养师', 'Kore', '陈浩 (เฉินฮ่าว)', '减脂上班族', 'Charon'],
  ['food', 'ลองหัดทำขนมไหว้พระจันทร์และเค้กครั้งแรก', 'เล่าเหตุการณ์ฮาๆ ตอนทำขนมไหม้และเทคนิคคุมไฟเตาอบ', 'A2-B1', '第一次在家烘焙差点翻车，互相分享搞笑经历和补救办法', '小美烤戚风蛋糕塌成了煎饼，阿明边笑边教她打发蛋白技巧。', '小美 (เสี่ยวเหม่ย)', '烘焙小白', 'Zephyr', '阿明 (อาหมิง)', '甜品爱好者', 'Puck'],
  ['food', 'เลือกซื้อของฝากจีนกลับไปฝากครอบครัว', 'เลือกขนมพื้นเมือง ชา และของที่ระลึกในงบพอดีๆ', 'A2-B1', '在特产店为父母、朋友和同事挑选体面又实用的伴手礼', '小宇和婷婷逛特产街，商量买什么既轻便大家又喜欢。', '小宇 (เสี่ยวอวี่)', '返程游客', 'Puck', '婷婷 (ถิงถิง)', '送礼达人', 'Kore'],

  // 5. debate (10)
  ['debate', 'ดีเบตการทำงาน: ทำที่บ้าน vs เข้าออฟฟิศ', 'ถกข้อดีข้อเสียของ WFH เป็นภาษาจีนระดับทำงานจริง', 'B1-B2', '讨论居家办公和去公司上班哪种效率更高、更适合成长', '林琳觉得在家办公省了通勤时间，而陈浩认为面对面沟通更有灵感。', '林琳 (หลินหลิน)', '产品经理', 'Kore', '陈浩 (เฉินฮ่าว)', '团队负责人', 'Fenrir'],
  ['debate', 'เช่าบ้านไปก่อน vs รีบซื้อคอนโดเป็นของตัวเอง', 'แลกเปลี่ยนมุมมองเรื่องหนี้สิน ความมั่นคง และอิสระทางการเงิน', 'B1-B2', '年轻人应该趁早贷款买房，还是租房把钱拿去投资与体验生活', '张经理分析资产和现金流，小雪觉得租房更自由灵活。', '张经理 (ผจก.จาง)', '稳健派', 'Charon', '小雪 (เสี่ยวเสวี่ย)', '自由派', 'Zephyr'],
  ['debate', 'ใบปริญญายังสำคัญเท่าทักษะจริงไหม?', 'ถกเรื่องการศึกษาในระบบกับการเรียนรู้ด้วยตัวเองยุคใหม่', 'C1', '在技能更新极快的时代，名校学历与实战作品集哪个更关键', '李总看重系统思维训练，子轩则认为实战项目更能证明实力。', '李总 (คุณหลี่)', '企业高管', 'Fenrir', '子轩 (จื่อเซวียน)', '自学创业者', 'Puck'],
  ['debate', 'อยู่เมืองใหญ่สู้ชีวิต vs กลับไปใช้ชีวิตสโลว์ไลฟ์', 'คุยเรื่องโอกาสเติบโตในเมืองใหญ่กับความสุขใกล้ธรรมชาติ', 'B1-B2', '留在一线大城市打拼机会多，还是去小城享受慢节奏更幸福', '雨桐喜欢大城市的展览与活力，阿凯向往海边小镇的宁静。', '雨桐 (อวี่ถง)', '都市派', 'Kore', '阿凯 (อาข่าย)', '慢生活派', 'Charon'],
  ['debate', 'วิดีโอสั้นทำให้คนเก่งขึ้นหรือสมาธิสั้นลง?', 'วิเคราะห์ผลกระทบของคลิปสั้นต่อการเรียนรู้และชีวิตประจำวัน', 'B1-B2', '短视频平台是高效的知识入口，还是偷走专注力的时间黑洞', '安安说自己靠短视频学会了剪辑，老王担心大家不再深度阅读。', '安安 (อันอัน)', '内容创作者', 'Zephyr', '老王 (เหล่าหวัง)', '阅读爱好者', 'Fenrir'],
  ['debate', 'เลือกงานที่รัก vs เลือกงานที่เงินดี', 'แลกเปลี่ยนมุมมองเรื่องความฝันกับความจริงเรื่องค่าครองชีพ', 'B1-B2', '应该追求热爱但收入不稳的梦想，还是先选高薪稳定的工作', '小美想做全职艺术创作，大伟建议先用主业养活热爱。', '小美 (เสี่ยวเหม่ย)', '理想主义者', 'Kore', '大伟 (ต้าเหว่ย)', '务实派', 'Charon'],
  ['debate', 'สังคมสแกนจ่าย 100% สะดวกหรือน่าห่วง?', 'คุยเรื่อง Mobile Payment ความสะดวก และผลกระทบต่อผู้สูงอายุ', 'B1-B2', '全面移动支付带来极致便利，但也带来隐私和老年人不便的问题', '小宇出门从不带钱包，王姐觉得保留现金支付依然很有必要。', '小宇 (เสี่ยวอวี่)', '移动支付派', 'Puck', '王姐 (เจ๊หวัง)', '传统便利派', 'Zephyr'],
  ['debate', 'ทำงานสัปดาห์ละ 4 วันจะเวิร์กจริงไหม?', 'ถกเรื่องประสิทธิภาพการทำงาน วัฒนธรรมองค์กร และเวลาครอบครัว', 'C1', '推行每周四天工作制是否真的能提高专注力而不影响公司营收', '林琳举出效率实验案例，赵经理则担心服务和制造行业难落地。', '林琳 (หลินหลิน)', '管理顾问', 'Kore', '赵经理 (ผจก.จ้าว)', '运营负责人', 'Fenrir'],
  ['debate', 'รถยนต์ไฟฟ้า EV พร้อมแทนรถน้ำมันหรือยัง?', 'คุยเรื่องสถานีชาร์จ การขับทางไกล และความคุ้มค่าระยะยาว', 'B1-B2', '新能源汽车在续航、充电和保值方面是否已经全面超越燃油车', '陈浩夸新能源车智能又省钱，阿明仍担心节假日高速排队充电。', '陈浩 (เฉินฮ่าว)', '新能源车主', 'Charon', '阿明 (อาหมิง)', '油车老司机', 'Puck'],
  ['debate', 'อ่านหนังสือเล่ม vs ฟังหนังสือเสียงระหว่างเดินทาง', 'คุยเรื่องการเก็บความรู้และอรรถรสของการอ่านแต่ละแบบ', 'A2-B1', '纸质书的沉浸手感与电子书听书的碎片效率，各自适合什么场景', '婷婷喜欢在纸书上写批注，苏苏习惯在通勤路上听书。', '婷婷 (ถิงถิง)', '纸书派', 'Zephyr', '苏苏 (ซูซู)', '听书派', 'Kore'],

  // 6. tech (10)
  ['tech', 'ถกประเด็นร้อน: AI จะแทนที่การเรียนภาษาไหม?', 'บทสนทนาระดับเจ้าของภาษาเรื่องเทคโนโลยี AI กับวัฒนธรรม', 'C1', '探讨人工智能翻译越来越强之后，人类是否还有必要深入学外语', '两人在科技展后喝咖啡，聊起实时翻译耳机能否真正替代学外语。', '雨桐 (อวี่ถง)', '语言学研究员', 'Zephyr', '子轩 (จื่อเซวียน)', 'AI产品创业者', 'Fenrir'],
  ['tech', 'ระวังแก๊งคอลเซ็นเตอร์และวิธีป้องกันออนไลน์', 'แชร์วิธีสังเกตข้อความหลอกลวงและตั้งรหัสผ่านให้ปลอดภัย', 'A2-B1', '交流如何识别电信诈骗、钓鱼链接以及保护个人账号安全', '阿明差点点进一条假快递短信，林琳教他几个防骗铁律。', '阿明 (อาหมิง)', '普通用户', 'Puck', '林琳 (หลินหลิน)', '安全工程师', 'Kore'],
  ['tech', 'บ้าน Smart Home สั่งงานด้วยเสียงคุ้มจริงไหม?', 'รีวิวอุปกรณ์บ้านอัจฉริยะ หุ่นยนต์ดูดฝุ่น และม่านไฟฟ้า', 'A2-B1', '聊全屋智能家居哪些最提升幸福感，哪些买回家其实吃灰', '小宇给家里装满智能感应灯，小美吐槽停网时差点摸黑走路。', '小宇 (เสี่ยวอวี่)', '极客玩家', 'Puck', '小美 (เสี่ยวเหม่ย)', '实用主义者', 'Zephyr'],
  ['tech', 'เริ่มหัดเขียนโค้ดตอนทำงานแล้วจะสายไปไหม?', 'แชร์วิธีฝึก Python/Web แบบใช้เครื่องมือช่วยในงานจริง', 'B1-B2', '非计算机专业上班族如何从零学编程并用来自动化日常工作', '小周想用代码自动处理Excel报表，向资深工程师陈浩请教路线。', '小周 (เสี่ยวโจว)', '运营专员', 'Kore', '陈浩 (เฉินฮ่าว)', '架构师', 'Charon'],
  ['tech', 'จัดระบบจดโน้ตให้หาเจอง่ายไม่รก', 'เปรียบเทียบแอปจดโน้ตกับสมุดกระดาษให้เหมาะกับสไตล์ตัวเอง', 'B1-B2', '讨论如何建立简单好用的个人知识库，不把时间浪费在折腾工具上', '大伟光美化笔记模板就花了三小时，苏苏教他化繁为简。', '大伟 (ต้าเหว่ย)', '工具控', 'Puck', '苏苏 (ซูซู)', '效率教练', 'Zephyr'],
  ['tech', 'แว่น AR จะเข้ามาเปลี่ยนวิธีทำงานในอนาคตไหม?', 'จินตนาการหน้าจอเสมือนจริงและการประชุมทางไกลยุคใหม่', 'C1', '轻量化AR眼镜能否取代手机成为下一代个人计算中心', '子轩刚体验完新款空间计算设备，和设计师婷婷聊起真实痛点。', '子轩 (จื่อเซวียน)', '科技评测人', 'Charon', '婷婷 (ถิงถิง)', '体验设计师', 'Kore'],
  ['tech', 'ลดเวลาจ้องมือถือวันละ 3 ชั่วโมงทำยังไงดี?', 'แชร์ทริกปิดแจ้งเตือนและคืนสมาธิให้ตัวเอง', 'A2-B1', '如何摆脱睡前刷手机停不下来的习惯，重新找回专注力', '安安发现自己每天屏幕时间高达八小时，向阿凯请教戒网妙招。', '安安 (อันอัน)', '重度手机用户', 'Zephyr', '阿凯 (อาข่าย)', '专注力达人', 'Fenrir'],
  ['tech', 'เบื้องหลังการทำแอปเล็กๆ คนเดียวให้มีรายได้', 'เล่าตั้งแต่หาไอเดีย ออกแบบ ไปจนถึงหาลูกค้าชุดแรก', 'B1-B2', '独立开发者分享如何在周末从零做出受用户欢迎的小工具', '阿明好奇雨桐是怎么在没有大团队的情况下做出第一款产品的。', '阿明 (อาหมิง)', '新手开发者', 'Puck', '雨桐 (อวี่ถง)', '独立开发者', 'Kore'],
  ['tech', 'รู้ทันภาพและเสียงปลอมจาก AI (Deepfake)', 'วิธีเตือนคนในบ้านและหลักการเช็กแหล่งข่าวก่อนแชร์', 'C1', 'AI换脸和拟声技术普及后，普通人如何核实信息真伪并提醒长辈', '老王和林琳讨论怎样用简单暗号防止家人接到AI诈骗电话。', '老王 (เหล่าหวัง)', '媒体编辑', 'Charon', '林琳 (หลินหลิน)', '科技科普作者', 'Zephyr'],
  ['tech', 'เลือกหูฟังตัดเสียงรบกวนสำหรับอ่านหนังสือและบินไกล', 'เทียบหูฟังครอบหูกับอินเอียร์เรื่องเสียงและความสบาย', 'A2-B1', '选购降噪耳机时对比佩戴舒适度、续航和通勤隔音效果', '小雪准备买一副学习用降噪耳机，向音频发烧友陈浩请教。', '小雪 (เสี่ยวเสวี่ย)', '备考学生', 'Kore', '陈浩 (เฉินฮ่าว)', '音频达人', 'Fenrir'],

  // 7. business (10)
  ['business', 'เจรจาธุรกิจนำเข้าสินค้าไทย-จีน', 'คุยเรื่อง MOQ ราคาส่ง และรอบจัดส่งกับโรงงานจีน', 'C1', '品牌负责人与中国工厂代表洽谈首批订单起订量、单价和交货周期', '双方刚看完样品，买方对质量很满意，但希望能降低首批起订量。', '李总 (คุณหลี่)', '品牌采购总监', 'Fenrir', '赵经理 (คุณจ้าว)', '工厂销售经理', 'Charon'],
  ['business', 'พิตช์ไอเดียสตาร์ทอัพกับนักลงทุน', 'นำเสนอจุดขาย โมเดลรายได้ และแผนขยายฐานลูกค้าอย่างมั่นใจ', 'C1', '创业者向投资人推介一款健康饮食AI应用，应对留存与盈利追问', '子轩刚讲完核心模式，投资人王总立刻追问复购率和护城河。', '子轩 (จื่อเซวียน)', '创业者', 'Puck', '王总 (คุณหวัง)', '风险投资人', 'Fenrir'],
  ['business', 'วางแผนไลฟ์สดและคอนเทนต์เปิดตัวสินค้า', 'คุยกลยุทธ์การตลาดออนไลน์และการเลือก KOL ให้คุ้มงบ', 'B1-B2', '筹划新品上线推广方案，权衡短视频种草与直播带货预算', '林琳和大伟讨论怎么用有限预算打响新茶饮品牌第一枪。', '林琳 (หลินหลิน)', '市场总监', 'Kore', '大伟 (ต้าเหว่ย)', '品牌创始人', 'Puck'],
  ['business', 'อยากเปิดร้านคาเฟ่เล็กๆ ต้องคำนวณต้นทุนอะไรบ้าง?', 'เจาะลึกค่าเช่า ค่าวัตถุดิบ และยอดขายต่อวันถึงจะอยู่รอด', 'B1-B2', '拆解开一家社区精品咖啡馆的房租、原料成本与回本周期', '阿凯梦想开一家温暖小店，请有开店经验的张经理帮他算清账。', '阿凯 (อาข่าย)', '准店主', 'Puck', '张经理 (ผจก.จาง)', '餐饮创业导师', 'Charon'],
  ['business', 'รับมือรีวิวด้านลบบนโซเชียลอย่างมืออาชีพ', 'วิธีขอโทษและแก้ปัญหาจนลูกค้ากลับมาประทับใจแบรนด์', 'B1-B2', '面对网上的负面差评，如何真诚致歉、快速补救并挽回口碑', '小雪和赵经理商量如何回应一次物流延误引发的客户吐槽。', '小雪 (เสี่ยวเสวี่ย)', '客服主管', 'Zephyr', '赵经理 (ผจก.จ้าว)', '公关负责人', 'Charon'],
  ['business', 'เอาสินค้าไทยไปบุกตลาดออนไลน์จีน', 'คุยเรื่องบรรจุภัณฑ์ การแปลจุดขาย และโลจิสติกส์ข้ามแดน', 'C1', '把泰国特色生活品牌引入中国跨境电商平台的选品与本土化策略', '安安向跨境电商老手李总请教新手最容易踩的合规与物流坑。', '安安 (อันอัน)', '跨境卖家', 'Kore', '李总 (คุณหลี่)', '跨境贸易顾问', 'Fenrir'],
  ['business', 'ทำแบรนด์พรีเมียมยังไงไม่ให้ต้องตัดราคาสู้?', 'คุยเรื่องการเล่าเรื่องแบรนด์และสร้างความแตกต่างที่ลูกค้ายอมจ่าย', 'C1', '摆脱价格战内卷，通过产品差异化和品牌故事建立高端价值感', '雨桐帮手工皮具创业者小宇梳理品牌定位和客户体验细节。', '雨桐 (อวี่ถง)', '品牌策划师', 'Zephyr', '小宇 (เสี่ยวอวี่)', '主理人', 'Puck'],
  ['business', 'ประชุมตั้งเป้าหมายไตรมาส (OKR) ให้คมชัด', 'คัดงานสำคัญที่สุด 3 เรื่องและตัดงานจุกจิกออก', 'C1', '季度复盘与目标对齐会议，把十个想法聚焦成三个核心突破口', '苏苏和陈浩一起砍掉低效需求，集中资源攻克核心增长点。', '苏苏 (ซูซู)', '运营总监', 'Kore', '陈浩 (เฉินฮ่าว)', '研发总监', 'Charon'],
  ['business', 'สร้างรายได้จากความรู้และคอร์สออนไลน์', 'แชร์วิธีสร้างความน่าเชื่อถือและออกแบบคอร์สที่คนเรียนได้ผลจริง', 'B1-B2', '把专业经验打造成受欢迎的在线训练营和知识专栏', '婷婷请教张经理怎么从零积累第一批信任自己的学员。', '婷婷 (ถิงถิง)', '知识博主', 'Zephyr', '张经理 (ผจก.จาง)', '课程顾问', 'Fenrir'],
  ['business', 'เคลียร์ใจหุ้นส่วนธุรกิจเมื่อมองทิศทางต่างกัน', 'คุยตรงไปตรงมาระหว่างโตเร็วแบบระดมทุนกับโตช้าแต่มั่นคง', 'C1', '两位联合创始人坦诚沟通公司节奏：该融资扩张还是稳健盈利', '林琳倾向先把现金流做稳，阿明认为现在必须抢占市场先机。', '林琳 (หลินหลิน)', '联合创始人', 'Kore', '阿明 (อาหมิง)', '联合创始人', 'Charon'],

  // 8. health (10)
  ['health', 'พอดแคสต์จีน: เลิกผัดวันประกันพรุ่งยังไงให้ได้ผล', 'รายการคุยสบายๆ แชร์เทคนิคสร้างวินัยจากนิสัยเล็กๆ', 'B1-B2', '一档热门中文播客节目，聊现代人为什么总爱拖延以及如何养成好习惯', '主持人阿凯开场聊起刷手机到半夜，向嘉宾苏老师请教实用方法。', '阿凯 (อาข่าย)', '播客主持人', 'Charon', '苏老师 (อ.ซู)', '时间管理作家', 'Zephyr', 'podcast'],
  ['health', 'แก้นอนไม่หลับและตื่นมาง่วงทั้งวัน', 'ปรับรูทีนก่อนนอน งดชากาแฟตอนเย็น และวิธีผ่อนคลายสมอง', 'A2-B1', '分享改善睡眠质量的睡前仪式，摆脱越躺越清醒的失眠困扰', '小美说自己躺下大脑就停不下来，小雪给她分享助眠呼吸法。', '小美 (เสี่ยวเหม่ย)', '失眠上班族', 'Kore', '小雪 (เสี่ยวเสวี่ย)', '睡眠顾问', 'Zephyr'],
  ['health', 'ฝึกวิ่ง 10 กิโลเมตรแรกจากคนไม่เคยวิ่ง', 'จัดตารางซ้อม เลือกรองเท้า และวิธีวิ่งไม่ให้เจ็บเข่า', 'A2-B1', '零基础准备人生第一个十公里跑步比赛的配速与护膝技巧', '大伟报名了城市公益跑，向跑团老手陈浩请教科学入门方法。', '大伟 (ต้าเหว่ย)', '跑步新手', 'Puck', '陈浩 (เฉินฮ่าว)', '马拉松跑友', 'Charon'],
  ['health', 'แก้อาการปวดคอ บ่า ไหล่ จากการนั่งหน้าคอมทั้งวัน', 'ปรับระดับเก้าอี้ จอคอม และท่ายืดกล้ามเนื้อ 3 นาที', 'A2-B1', '久坐办公族如何通过调整坐姿和办公室拉伸缓解肩颈酸痛', '阿明写代码写到肩膀僵硬，安安教他几个坐着就能做的放松动作。', '阿明 (อาหมิง)', '程序员', 'Puck', '安安 (อันอัน)', '理疗师', 'Kore'],
  ['health', 'ฟื้นใจจากความเหนื่อยล้าและภาวะหมดไฟ', 'คุยอย่างอบอุ่นเรื่องการตั้งขอบเขตและให้เวลาตัวเองได้พัก', 'B1-B2', '面对工作倦怠和情绪内耗，如何给自己松绑并找回生活节奏', '小周坦言最近提不起劲，苏老师温和地陪他梳理压力来源。', '小周 (เสี่ยวโจว)', '高压职场人', 'Fenrir', '苏老师 (อ.ซู)', '心理咨询师', 'Zephyr'],
  ['health', 'สั่งอาหารนอกบ้านยังไงให้ดีต่อสุขภาพและยังอร่อย', 'เทคนิคบาลานซ์ผัก โปรตีน และลดมันลดเค็มเวลาสั่งเดลิเวอรี', 'A2-B1', '天天点外卖或在外吃饭时，怎样聪明搭配营养又不委屈嘴巴', '小宇向营养师婷婷请教点餐技巧，避免下午犯困长胖。', '小宇 (เสี่ยวอวี่)', '外卖常客', 'Charon', '婷婷 (ถิงถิง)', '营养顾问', 'Kore'],
  ['health', 'ฝึกหายใจและอยู่กับปัจจุบัน 5 นาทีระหว่างวัน', 'วิธีลดความฟุ้งซ่านและตั้งสติแบบทำได้ทันทีบนรถไฟฟ้า', 'B1-B2', '把五分钟正念呼吸融入通勤和午休，快速平复焦虑思绪', '林琳觉得打坐太难坚持，雨桐介绍在走路和喝茶时也能练习的方法。', '林琳 (หลินหลิน)', '爱多想的人', 'Zephyr', '雨桐 (อวี่ถง)', '正念导师', 'Kore'],
  ['health', 'ชาเลนจ์งดชานมและน้ำตาล 14 วัน', 'เพื่อนสองคนมารีวิวความทรมานช่วงแรกกับความสดชื่นที่ตามมา', 'A2-B1', '两位奶茶爱好者挑战十四天控糖，中途互相打气分享身体变化', '大伟路过奶茶店差点破功，安安说皮肤变亮了精神也更好。', '大伟 (ต้าเหว่ย)', '奶茶重度粉', 'Puck', '安安 (อันอัน)', '打卡搭子', 'Kore'],
  ['health', 'ถนอมสายตาสำหรับคนอ่านหนังสือและจ้องจอนานๆ', 'กฎพักสายตา การปรับแสงไฟ และวิธีลดอาการตาแห้ง', 'A2-B1', '长时间看电脑和手机屏幕后如何护眼、缓解眼干与视疲劳', '小雪最近备考眼睛发涩，老王医生分享几个简单有效的护眼习惯。', '小雪 (เสี่ยวเสวี่ย)', '备考学生', 'Zephyr', '老王医生 (หมอหวัง)', '眼科医生', 'Charon'],
  ['health', 'เดินวันละ 8,000 ก้าวเปลี่ยนสุขภาพได้จริงไหม?', 'คุยเรื่องการขยับร่างกายเบาๆ ที่ทำได้ทุกวันแบบไม่ฝืนใจ', 'A2-B1', '为什么每天轻松快走比偶尔猛练更能长期改善体能和心情', '阿凯和王姐分享把散步变成每天最解压时光的小习惯。', '阿凯 (อาข่าย)', '健康博主', 'Fenrir', '王姐 (เจ๊หวัง)', '散步达人', 'Kore'],

  // 9. social (10)
  ['social', 'ชวนคุยกับคนแปลกหน้าในงานสัมมนาอย่างเป็นธรรมชาติ', 'ฝึกเปิดบทสนทนาอย่างสุภาพและหาจุดเชื่อมโยงร่วมกัน', 'A2-B1', '在行业交流会上大方自然地与陌生人破冰聊天并交换联系方式', '子轩和林琳在茶歇区碰巧聊起刚才的主题分享，相谈甚欢。', '子轩 (จื่อเซวียน)', '参会者', 'Puck', '林琳 (หลินหลิน)', '分享嘉宾', 'Kore'],
  ['social', 'ปฏิเสธคำชวนอย่างนุ่มนวลไม่ให้เพื่อนเสียใจ', 'ฝึกพูดปฏิเสธเวลารู้สึกเหนื่อยและอยากพักผ่อนอยู่บ้าน', 'A2-B1', '周末太累想在家充电，如何真诚礼貌地婉拒朋友聚会邀请', '雨桐坦诚告诉小美这周实在太累，约好下周末再好好聚。', '雨桐 (อวี่ถง)', '内向好友', 'Zephyr', '小美 (เสี่ยวเหม่ย)', '体贴闺蜜', 'Kore'],
  ['social', 'เพื่อนเก่าสมัยมหาลัยกลับมาเจอกันรอบ 5 ปี', 'อัปเดตชีวิตและเล่าวีรกรรมสมัยเรียนอย่างอบอุ่น', 'B1-B2', '毕业五年后在老校门附近重逢，回忆大学趣事并聊聊各自成长', '陈浩和安安点了一桌以前常吃的小菜，聊起当年赶论文的窘事。', '陈浩 (เฉินฮ่าว)', '老同学', 'Charon', '安安 (อันอัน)', '归来好友', 'Zephyr'],
  ['social', 'พี่น้องวางแผนเซอร์ไพรส์วันครบรอบแต่งงานพ่อแม่', 'ช่วยกันเลือกร้านอาหาร ทำวิดีโอรวมภาพ และเก็บความลับ', 'A2-B1', '兄妹俩悄悄筹划父母结婚三十周年纪念晚餐和惊喜礼物', '大伟和婷婷商量怎么瞒过特别精明的妈妈把亲戚都请来。', '大伟 (ต้าเหว่ย)', '哥哥', 'Puck', '婷婷 (ถิงถิง)', '妹妹', 'Kore'],
  ['social', 'แบ่งงานบ้านในคู่รักให้ลงตัวและสบายใจทั้งคู่', 'สื่อสารความคาดหวังอย่างอ่อนโยนและเห็นใจกัน', 'B1-B2', '伴侣之间温和坦诚地沟通家务分工，既公平又保留各自休息时间', '阿明和小雪把做饭、洗碗和周末大扫除重新合理分配了一遍。', '阿明 (อาหมิง)', '伴侣', 'Fenrir', '小雪 (เสี่ยวเสวี่ย)', '伴侣', 'Zephyr'],
  ['social', 'ปลอบใจเพื่อนที่เพิ่งพลาดโอกาสงานในฝัน', 'ฝึกการรับฟังอย่างอบอุ่นและช่วยเพื่อนมองเห็นคุณค่าตัวเอง', 'B1-B2', '安慰刚收到心仪公司拒信的好朋友，陪他梳理情绪重新出发', '小宇终面落选情绪低落，苏苏耐心倾听并帮他看到自己的进步。', '小宇 (เสี่ยวอวี่)', '求职好友', 'Puck', '苏苏 (ซูซู)', '暖心挚友', 'Kore'],
  ['social', 'ขอโทษเพื่อนอย่างจริงใจหลังเผลอหงุดหงิดใส่', 'ฝึกการยอมรับผิดอย่างเปิดใจเพื่อรักษามิตรภาพ', 'B1-B2', '因为压力大对朋友语气太冲，主动道歉并修复彼此信任', '阿凯主动约小周喝咖啡，真诚为昨天的急躁道歉。', '阿凯 (อาข่าย)', '道歉的朋友', 'Charon', '小周 (เสี่ยวโจว)', '好朋友', 'Zephyr'],
  ['social', 'ไปเรียนต่อต่างประเทศครั้งแรกแล้วคิดถึงบ้าน', 'แชร์ความรู้สึก วิธีปรับตัว และเรื่องดีๆ ที่ได้เรียนรู้', 'B1-B2', '独自出国留学第一个冬天特别想家，跟家里表哥视频倾诉与打气', '安安分享刚到陌生城市的不安，表哥陈浩温柔鼓励她慢慢适应。', '安安 (อันอัน)', '留学生', 'Kore', '陈浩 (เฉินฮ่าว)', '表哥', 'Fenrir'],
  ['social', 'เคล็ดลับการฟังให้คนรู้สึกสบายใจเมื่อได้คุยกับเรา', 'คุยเรื่องทักษะการสื่อสาร การจำรายละเอียด และความจริงใจ', 'B1-B2', '聊聊为什么有些人总能让人一见如故，分享真诚倾听的小方法', '小美向大家都很喜欢的王姐请教高情商沟通秘诀。', '小美 (เสี่ยวเหม่ย)', '好奇听众', 'Zephyr', '王姐 (เจ๊หวัง)', '沟通达人', 'Charon'],
  ['social', 'อยากเลี้ยงสัตว์ตัวแรก: เลี้ยงแมวหรือเลี้ยงหมาดี?', 'ช่วยกันคิดเรื่องพื้นที่ เวลาดูแล และนิสัยของสัตว์แต่ละชนิด', 'A2-B1', '上班族第一次养宠物，纠结养黏人的小狗还是独立的猫咪', '婷婷特别喜欢金毛，大伟提醒公寓空间和时间更适合养猫。', '婷婷 (ถิงถิง)', '狗狗粉', 'Kore', '大伟 (ต้าเหว่ย)', '猫咪粉', 'Puck'],

  // 10. culture (10)
  ['culture', 'เม้าท์หนังไซไฟหักมุมหลังเดินออกจากโรง', 'วิเคราะห์ตอนจบสุดช็อกและปมลับที่ซ่อนไว้ตลอดเรื่อง', 'B1-B2', '刚看完一部烧脑科幻大片，边走边热烈讨论开放式结局和彩蛋', '小宇被反转震撼到说不出话，雨桐却觉得中间有个逻辑漏洞。', '小宇 (เสี่ยวอวี่)', '影迷', 'Puck', '雨桐 (อวี่ถง)', '影评爱好者', 'Kore'],
  ['culture', 'แนะนำซีรีส์จีนน่าดูสำหรับวันหยุดยาว', 'ชวนดูซีรีส์สืบสวน พีเรียด และรอมคอมแบบไม่สปอยล์', 'A2-B1', '互相安利适合周末一口气追完的悬疑剧、古装剧和治愈喜剧', '小雪请阿明推荐节奏紧凑、不拖沓又下饭的好剧。', '小雪 (เสี่ยวเสวี่ย)', '追剧观众', 'Zephyr', '阿明 (อาหมิง)', '剧荒救星', 'Charon'],
  ['culture', 'ความต่างวัฒนธรรมการทำงานในจีนและต่างชาติ', 'คุยเรื่องการสื่อสารตรงๆ กับการรักษาน้ำใจในทีมข้ามวัฒนธรรม', 'C1', '对比跨国团队里直接表达与含蓄委婉的职场沟通文化差异', '林琳和赵经理分享在跨国合作中遇到的有趣文化小插曲。', '林琳 (หลินหลิน)', '跨国项目经理', 'Kore', '赵经理 (ผจก.จ้าว)', '海外负责人', 'Fenrir'],
  ['culture', 'พอดแคสต์: เรียนภาษาจีนยังไงให้พูดคล่องเหมือนเจ้าของภาษา', 'คุยเรื่องการฝึกฟังจากบริบทจริงและการกล้าพูดออกเสียง', 'B1-B2', '播客对谈：为什么沉浸式听力和大胆开口比死背单词表更有效', '主持人阿凯采访语言达人苏老师，揭秘自然习得外语的关键。', '阿凯 (อาข่าย)', '播客主持', 'Charon', '苏老师 (อ.ซู)', '多语达人', 'Zephyr', 'podcast'],
  ['culture', 'แชร์เพลย์ลิสต์เพลงโปรดและคอนเสิร์ตสุดประทับใจ', 'แลกเปลี่ยนเพลงฟังตอนทำงานและเล่าบรรยากาศดูคอนเสิร์ตสด', 'A2-B1', '互换学习工作歌单，回忆最难忘的一次现场音乐节经历', '大伟和安安分享各自单曲循环的民谣与流行歌。', '大伟 (ต้าเหว่ย)', '音乐迷', 'Puck', '安安 (อันอัน)', 'Livehouse常客', 'Kore'],
  ['culture', 'ทำไมวัยรุ่นยุคนี้กลับมาฮิตกล้องฟิล์มกับแผ่นเสียง?', 'คุยเรื่องเสน่ห์ความช้าและความตั้งใจในยุคดิจิทัล', 'B1-B2', '数码时代为什么越来越多年轻人迷上胶片相机和黑胶唱片', '陈浩刚洗出一卷胶片，跟雨桐聊起等待成片带来的惊喜感。', '陈浩 (เฉินฮ่าว)', '胶片玩家', 'Fenrir', '雨桐 (อวี่ถง)', '黑胶收藏者', 'Zephyr'],
  ['culture', 'หนังสือเล่มโปรดที่เปลี่ยนมุมมองชีวิต', 'เล่าข้อคิดจากหนังสือดีๆ ที่หยิบมาอ่านซ้ำได้ไม่เบื่อ', 'B1-B2', '分享一本让自己对时间、选择与成长产生全新思考的好书', '老王和婷婷边喝茶边交流各自今年最推荐的一本书。', '老王 (เหล่าหวัง)', '非虚构读者', 'Charon', '婷婷 (ถิงถิง)', '小说爱好者', 'Kore'],
  ['culture', 'คืนบอร์ดเกมและเกมเล่นกับเพื่อนสุดฮา', 'นัดแก๊งเล่นบอร์ดเกมและแซวกลยุทธ์ของกันและกัน', 'A2-B1', '策划周五桌游之夜，互相调侃上次玩推理游戏时的搞笑操作', '小周和小美商量选轻松搞笑还是烧脑阵营类桌游。', '小周 (เสี่ยวโจว)', '桌游主持人', 'Puck', '小美 (เสี่ยวเหม่ย)', '推理玩家', 'Fenrir'],
  ['culture', 'สำนวนจีนติดปากที่คนจีนใช้จริงทุกวันแต่ไม่มีในตำรา', 'พิธีกรสองคนสาธิตวิธีใช้สำนวนปากเปล่าอย่างเป็นธรรมชาติ', 'B1-B2', '两位母语者用生动对话演示日常超高频的地道口语和俗语', '苏苏和阿凯自然穿插“顺其自然”“不打不相识”等表达并闲聊。', '苏苏 (ซูซู)', '双语主持', 'Zephyr', '阿凯 (อาข่าย)', '搭档主持', 'Charon', 'podcast'],
  ['culture', 'จินตนาการโลกในอีก 20 ปีข้างหน้า', 'คุยสนุกๆ เรื่องการเดินทาง การเรียน และชีวิตประจำวันปี 2046', 'C1', '畅想二十年后的城市交通、教育方式和日常生活会变成什么样', '子轩和林琳脑洞大开，讨论哪些科幻场景会最早走进现实。', '子轩 (จื่อเซวียน)', '未来畅想者', 'Puck', '林琳 (หลินหลิน)', '理性观察者', 'Kore'],
];

function hydrateSeeds(seeds: RawSeed[], lang: 'EN' | 'CN'): DuoScenarioConfig[] {
  return seeds.map((s, idx) => {
    const [
      catId,
      titleTh,
      summaryTh,
      difficulty,
      topic,
      openingContext,
      aName,
      aRole,
      aVoice,
      bName,
      bRole,
      bVoice,
      mode,
    ] = s;
    const personalityA =
      lang === 'CN'
        ? `自然亲切，表达生动有感染力，善于接话并提出有趣的问题（${aRole}）。`
        : `Warm, expressive, natural conversationalist who reacts genuinely and keeps the chat lively (${aRole}).`;
    const personalityB =
      lang === 'CN'
        ? `机智幽默，观点鲜明，爱举生活例子与对方自然互动（${bRole}）。`
        : `Witty, articulate, grounded with playful humor and real-life stories (${bRole}).`;

    return {
      id: `${lang.toLowerCase()}-${catId}-${idx + 1}`,
      titleTh,
      categoryId: catId,
      categoryTh: CAT_LABEL_MAP[catId] || catId,
      summaryTh,
      lang,
      difficulty,
      topic,
      openingContext,
      speakerA: {
        name: aName,
        role: aRole,
        personality: personalityA,
        voiceName: aVoice,
      },
      speakerB: {
        name: bName,
        role: bRole,
        personality: personalityB,
        voiceName: bVoice === aVoice ? (aVoice === 'Puck' ? 'Kore' : 'Puck') : bVoice,
      },
      interactionMode: mode || 'trio',
    };
  });
}

export const DUO_PRESETS_EN_100: DuoScenarioConfig[] = hydrateSeeds(EN_SEEDS, 'EN');
export const DUO_PRESETS_CN_100: DuoScenarioConfig[] = hydrateSeeds(CN_SEEDS, 'CN');
