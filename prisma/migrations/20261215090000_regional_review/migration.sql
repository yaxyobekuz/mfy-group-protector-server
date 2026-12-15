BEGIN;
ALTER TABLE users ADD COLUMN view_category_id TEXT REFERENCES issue_categories(id) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE issues ADD COLUMN reply_draft TEXT, ADD COLUMN reply_review_reason TEXT, ADD COLUMN reply_requester TEXT;
UPDATE issue_categories SET name='Ekologiya', org_name='Ekologiya va iqlim oʻzgarishi boʻlimi', description='Havo va suvning ifloslanishi, noqonuniy chiqindi tashlash yoki yoqish, daraxt kesish', icon='tree', updated_at=now()
 WHERE id='cmw4v7wkx0002nqvwe9ohqhj2' AND name LIKE 'Ekologiya%';
INSERT INTO issue_categories (id,name,org_name,description,color,icon,sla_hours,sort_order,updated_at)
 VALUES ('ctoza20261215andijon00001','Toza hudud','“Toza hudud” sanitariya-tozalash xizmati','Maishiy chiqindini yigʻish, olib ketish, grafik, konteyner va xizmat haqi','#0D9488','trash',72,55,now());
COMMIT;
