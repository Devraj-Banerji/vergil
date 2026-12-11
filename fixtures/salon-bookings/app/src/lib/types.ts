export type Stylist = {
  id: string;
  name: string;
  bio: string;
  photo_url: string | null;
  specialties: string[];
};

export type Booking = {
  id: string;
  stylist_id: string;
  customer_name: string;
  customer_email: string;
  customer_phone: string;
  starts_at: string;
  service: string;
  notes: string | null;
};
