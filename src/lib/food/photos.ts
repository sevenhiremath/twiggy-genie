export interface Photo {
  img: string;
  /** Width divided by height. */
  shape: number;
  by: string;
  license: string;
  licenseUrl: string | null;
  page: string;
}

// Real photos from Wikimedia Commons, by dish name. Keep the photographer, licence and page with each one.
// The order here is the order on the first screen.
export const PHOTOS: Record<string, Photo> = {
  "Masala Dosa": {
    "img": "https://thumb.wikimedia.org/wikipedia/commons/thumb/8/8f/Rameshwaram_Cafe_Dosa.jpg/1280px-Rameshwaram_Cafe_Dosa.jpg",
    "shape": 1.328,
    "by": "Asamboi",
    "license": "CC BY-SA 4.0",
    "licenseUrl": "https://creativecommons.org/licenses/by-sa/4.0/",
    "page": "https://commons.wikimedia.org/wiki/File:Rameshwaram_Cafe_Dosa.jpg"
  },
  "Butter Chicken": {
    "img": "https://thumb.wikimedia.org/wikipedia/commons/thumb/f/fb/Butter_Chicken%2C_City_Grill_Kottayam.jpg/1280px-Butter_Chicken%2C_City_Grill_Kottayam.jpg",
    "shape": 1.333,
    "by": "Vis M",
    "license": "CC BY-SA 4.0",
    "licenseUrl": "https://creativecommons.org/licenses/by-sa/4.0",
    "page": "https://commons.wikimedia.org/wiki/File:Butter_Chicken,_City_Grill_Kottayam.jpg"
  },
  "Vada Pav": {
    "img": "https://thumb.wikimedia.org/wikipedia/commons/thumb/3/37/Vada_Pav_-_A_Burger_for_Common_Men_in_India.jpg/1280px-Vada_Pav_-_A_Burger_for_Common_Men_in_India.jpg",
    "shape": 1.333,
    "by": "Samdhal",
    "license": "CC BY-SA 4.0",
    "licenseUrl": "https://creativecommons.org/licenses/by-sa/4.0",
    "page": "https://commons.wikimedia.org/wiki/File:Vada_Pav_-_A_Burger_for_Common_Men_in_India.jpg"
  },
  "Chole Bhature": {
    "img": "https://thumb.wikimedia.org/wikipedia/commons/thumb/6/6a/Bikaner_chole_bhature.jpg/1280px-Bikaner_chole_bhature.jpg",
    "shape": 1.333,
    "by": "Aleemk72",
    "license": "CC BY-SA 4.0",
    "licenseUrl": "https://creativecommons.org/licenses/by-sa/4.0",
    "page": "https://commons.wikimedia.org/wiki/File:Bikaner_chole_bhature.jpg"
  },
  "Gulab Jamun": {
    "img": "https://thumb.wikimedia.org/wikipedia/commons/thumb/d/d9/Golu_molus.jpg/1280px-Golu_molus.jpg",
    "shape": 1.778,
    "by": "Jagruti Shavick",
    "license": "CC BY-SA 4.0",
    "licenseUrl": "https://creativecommons.org/licenses/by-sa/4.0",
    "page": "https://commons.wikimedia.org/wiki/File:Golu_molus.jpg"
  },
  "Aloo Paratha": {
    "img": "https://thumb.wikimedia.org/wikipedia/commons/thumb/8/84/Aloo_Parantha_Makkhan_Maar_Ke.JPG/1280px-Aloo_Parantha_Makkhan_Maar_Ke.JPG",
    "shape": 1.78,
    "by": "Reyacarmelite",
    "license": "CC BY-SA 4.0",
    "licenseUrl": "https://creativecommons.org/licenses/by-sa/4.0",
    "page": "https://commons.wikimedia.org/wiki/File:Aloo_Parantha_Makkhan_Maar_Ke.JPG"
  },
  "Pani Puri": {
    "img": "https://thumb.wikimedia.org/wikipedia/commons/thumb/e/e9/Gol_Guppas-Noida-UP-SP001.jpg/1280px-Gol_Guppas-Noida-UP-SP001.jpg",
    "shape": 1.501,
    "by": "Sutapa Pal",
    "license": "CC BY-SA 4.0",
    "licenseUrl": "https://creativecommons.org/licenses/by-sa/4.0",
    "page": "https://commons.wikimedia.org/wiki/File:Gol_Guppas-Noida-UP-SP001.jpg"
  },
  "Idli Sambar": {
    "img": "https://thumb.wikimedia.org/wikipedia/commons/thumb/b/b9/Breakfast_South_India.jpg/1280px-Breakfast_South_India.jpg",
    "shape": 1.494,
    "by": "Harsha K R",
    "license": "CC BY-SA 2.0",
    "licenseUrl": "https://creativecommons.org/licenses/by-sa/2.0",
    "page": "https://commons.wikimedia.org/wiki/File:Breakfast_South_India.jpg"
  },
  "Dal Makhani": {
    "img": "https://thumb.wikimedia.org/wikipedia/commons/thumb/3/3e/Dal_Makhani..JPG/1280px-Dal_Makhani..JPG",
    "shape": 1.333,
    "by": "Miansari66",
    "license": "CC0",
    "licenseUrl": "http://creativecommons.org/publicdomain/zero/1.0/deed.en",
    "page": "https://commons.wikimedia.org/wiki/File:Dal_Makhani..JPG"
  },
  "Pav Bhaji": {
    "img": "https://thumb.wikimedia.org/wikipedia/commons/thumb/1/16/Mothers_Made_Yummy_Pav_Bhajji.JPG/1280px-Mothers_Made_Yummy_Pav_Bhajji.JPG",
    "shape": 1.501,
    "by": "Pratik1203",
    "license": "CC BY-SA 4.0",
    "licenseUrl": "https://creativecommons.org/licenses/by-sa/4.0",
    "page": "https://commons.wikimedia.org/wiki/File:Mothers_Made_Yummy_Pav_Bhajji.JPG"
  },
  "Chocolate Brownie": {
    "img": "https://thumb.wikimedia.org/wikipedia/commons/thumb/f/f8/AIMG_8475_Brownies.jpg/1280px-AIMG_8475_Brownies.jpg",
    "shape": 1.905,
    "by": "Xocolatl",
    "license": "CC BY-SA 4.0",
    "licenseUrl": "https://creativecommons.org/licenses/by-sa/4.0",
    "page": "https://commons.wikimedia.org/wiki/File:AIMG_8475_Brownies.jpg"
  },
  "Bhel Puri": {
    "img": "https://thumb.wikimedia.org/wikipedia/commons/thumb/c/ca/BHEL_PURI_PUNE_050.jpg/1280px-BHEL_PURI_PUNE_050.jpg",
    "shape": 1.778,
    "by": "Manoj2095",
    "license": "CC BY-SA 4.0",
    "licenseUrl": "https://creativecommons.org/licenses/by-sa/4.0",
    "page": "https://commons.wikimedia.org/wiki/File:BHEL_PURI_PUNE_050.jpg"
  },
  "Rava Upma": {
    "img": "https://thumb.wikimedia.org/wikipedia/commons/thumb/6/69/Upma_of_Kerala.jpg/1280px-Upma_of_Kerala.jpg",
    "shape": 1.333,
    "by": "Vis M",
    "license": "CC BY-SA 4.0",
    "licenseUrl": "https://creativecommons.org/licenses/by-sa/4.0",
    "page": "https://commons.wikimedia.org/wiki/File:Upma_of_Kerala.jpg"
  },
  "Rasmalai": {
    "img": "https://thumb.wikimedia.org/wikipedia/commons/thumb/4/45/Rasa_malai.jpg/1280px-Rasa_malai.jpg",
    "shape": 1.501,
    "by": "Subhransuphotography",
    "license": "CC BY-SA 4.0",
    "licenseUrl": "https://creativecommons.org/licenses/by-sa/4.0",
    "page": "https://commons.wikimedia.org/wiki/File:Rasa_malai.jpg"
  }
};
